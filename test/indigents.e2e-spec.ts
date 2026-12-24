import { randomInt, randomUUID } from 'node:crypto';
import { readSheet } from 'read-excel-file/node';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
  loginSuperAdmin,
  startingChoices,
} from './helpers.js';

/** A valid, almost surely unused National ID. */
const newId = () => {
  const two = (max: number) => String(randomInt(1, max + 1)).padStart(2, '0');
  const serial = String(randomInt(100_000)).padStart(5, '0');
  return `2${String(randomInt(40, 100))}${two(12)}${two(28)}31${serial}`;
};
const newPhone = () => `010${String(randomInt(1e8)).padStart(8, '0')}`;

let choices: { districtId: string; typeIds: string[] };

const person = (overrides: object = {}) => ({
  nationalId: newId(),
  fullName: 'نادية فتحي عبد الرحمن',
  phones: [newPhone()],
  ...choices,
  address: '',
  maritalStatus: 'widowed',
  dependentsCount: 3,
  occupation: 'عاملة نظافة',
  ...overrides,
});

describe('Indigent registry (e2e)', () => {
  let t: TestApp;
  let reviewer: string;
  let superAdmin: string;
  let charityId: string;
  let owner: string;
  let otherCharity: string;

  beforeAll(async () => {
    t = await createTestApp();
    const signIn = async (opts: Parameters<typeof createUser>[1]) =>
      login(t, (await createUser(t.prisma, opts)).username);
    reviewer = await signIn({ role: 'admin', grants: ['indigents_review'] });
    charityId = (await createCharity(t.prisma)).id;
    owner = await signIn({ role: 'charity_owner', charityId });
    otherCharity = await signIn({
      role: 'charity_employee',
      charityId: (await createCharity(t.prisma)).id,
    });

    superAdmin = await loginSuperAdmin(t);
    choices = await startingChoices(t.prisma);
  });
  afterAll(async () => {
    await t.app.close();
  });

  const call =
    (method: 'get' | 'post' | 'put' | 'patch') =>
    (path: string, cookie: string, body?: object) =>
      t.http()[method](`/api${path}`).set('Cookie', cookie).send(body);
  const get = call('get');
  const post = call('post');
  const put = call('put');
  const patch = call('patch');
  const lookup = async (nationalId: string, cookie: string) =>
    (await post('/indigents/lookup', cookie, { nationalId }).expect(200)).body;
  const submit = async (body: object, cookie = owner) =>
    (await post('/indigent-requests', cookie, body).expect(201)).body
      .id as string;

  it('takes a person from request to registry', async () => {
    const body = person();
    expect(await lookup(body.nationalId, owner)).toEqual({ result: 'none' });
    const id = await submit(body);

    // Under review for everyone, but only its own charity can open it
    expect(await lookup(body.nationalId, owner)).toEqual({
      result: 'pending',
      requestId: id,
    });
    expect(await lookup(body.nationalId, otherCharity)).toEqual({
      result: 'pending',
      requestId: null,
    });
    await get(`/indigent-requests/${id}`, otherCharity).expect(404);
    const again = await post('/indigent-requests', otherCharity, body);
    expect(again.status).toBe(409);
    expect(again.body.details).toEqual({ field: 'nationalId.pending' });

    const { indigentId } = (
      await post(`/indigent-requests/${id}/approve`, reviewer, {}).expect(200)
    ).body;
    const profile = (
      await get(`/indigents/${indigentId}`, otherCharity).expect(200)
    ).body;
    expect(profile).toMatchObject({
      fullName: body.fullName,
      birthDate: `19${body.nationalId.slice(1, 3)}-${body.nationalId.slice(3, 5)}-${body.nationalId.slice(5, 7)}`,
      occupation: 'عاملة نظافة',
      address: null,
      district: { id: choices.districtId, nameAr: 'الدهار' },
      types: [{ id: choices.typeIds[0], nameAr: 'أرامل' }],
      status: 'active',
      createdByCharity: { nameAr: 'جمعية اختبار' },
    });
    expect((await lookup(body.nationalId, otherCharity)).result).toBe('found');

    const decidedTwice = await post(
      `/indigent-requests/${id}/reject`,
      reviewer,
      { note: 'x' },
    ).expect(409);
    expect(decidedTwice.body.details).toEqual({ field: 'request' });
    const registered = await post('/indigent-requests', owner, body);
    expect(registered.body.details).toEqual({ field: 'nationalId.registered' });

    const actions = await t.prisma.auditLog.findMany({
      where: { entityId: { in: [id, indigentId] } },
      orderBy: { id: 'asc' },
    });
    expect(actions.map((a) => a.action)).toEqual([
      'indigent_request.submitted',
      'indigent_request.approved',
      'indigent.created',
    ]);
  });

  it('lists only people with a confirmed report when asked', async () => {
    const tag = randomUUID().slice(0, 8);
    const [one, two] = [1, 2].map((n) => person({ fullName: `${tag} ${n}` }));
    await post('/indigents', reviewer, one).expect(201);
    await post('/indigents', reviewer, two).expect(201);
    await t.prisma.indigent.update({
      where: { nationalId: one.nationalId },
      data: { isFlagged: true },
    });
    const found = async (body: object) =>
      (
        await post('/indigents/search', reviewer, { q: tag, ...body }).expect(
          200,
        )
      ).body;
    expect((await found({})).total).toBe(2);
    expect((await found({ flagged: true })).items).toMatchObject([
      { nationalId: one.nationalId, isFlagged: true },
    ]);
  });

  it('sends a request back for changes, and rejects with a reason', async () => {
    const body = person();
    const id = await submit(body);
    await put(`/indigent-requests/${id}`, owner, body).expect(409);
    await post(`/indigent-requests/${id}/request-changes`, reviewer, {
      note: ' ',
    }).expect(400);
    await post(`/indigent-requests/${id}/request-changes`, reviewer, {
      note: 'الاسم ناقص',
    }).expect(204);

    expect(await lookup(body.nationalId, owner)).toEqual({
      result: 'changes_requested',
      requestId: id,
    });
    expect(await lookup(body.nationalId, otherCharity)).toEqual({
      result: 'none',
    });
    await put(`/indigent-requests/${id}`, otherCharity, body).expect(404);
    await put(`/indigent-requests/${id}`, owner, {
      ...body,
      fullName: 'نادية فتحي عبد الرحمن علي',
    }).expect(204);
    await post(`/indigent-requests/${id}/reject`, reviewer, {
      note: 'مكرر',
    }).expect(204);

    const seen = (await get(`/indigent-requests/${id}`, owner).expect(200))
      .body;
    expect(seen).toMatchObject({
      status: 'rejected',
      reviewNote: 'مكرر',
      data: {
        fullName: 'نادية فتحي عبد الرحمن علي',
        district: { nameAr: 'الدهار' },
        types: [{ nameAr: 'أرامل' }],
      },
    });
    const listed = (
      await get('/indigent-requests?status=rejected', owner).expect(200)
    ).body;
    expect(listed.items.map((r: { id: string }) => r.id)).toContain(id);
    expect(listed.total).toBe(listed.counts.rejected);
    const others = (await get('/indigent-requests', otherCharity)).body;
    expect(others.items).toEqual([]);
  });

  describe('editing', () => {
    const register = async (overrides: object = {}) => {
      const body = person(overrides);
      const res = await post('/indigents', reviewer, body).expect(201);
      return { ...body, id: res.body.id as string };
    };
    const profile = async (id: string, cookie: string) =>
      (await get(`/indigents/${id}`, cookie).expect(200)).body;
    const ask = (indigentId: string, changes: object, cookie = owner) =>
      post('/indigent-requests/edit', cookie, {
        indigentId,
        changes,
        reason: 'تغير الوضع',
      });

    it('shows a charity edit before and after, and applies it once approved', async () => {
      const known = await register();
      const phone = newPhone();
      const other = await t.prisma.indigentType.findFirstOrThrow({
        where: { isActive: true, id: { not: choices.typeIds[0] } },
      });
      const sent = await ask(known.id, {
        fullName: known.fullName, // the same: not part of the request
        phones: [phone],
        occupation: null,
        typeIds: [other.id],
        status: 'moved',
      }).expect(201);
      const requestId = sent.body.id as string;

      // Nothing changes yet, and one edit per charity waits at a time
      expect(await profile(known.id, owner)).toMatchObject({
        phones: known.phones,
        status: 'active',
        openEdits: [{ requestId, status: 'pending', own: true }],
      });
      const twice = await ask(known.id, { address: 'x' }).expect(409);
      expect(twice.body.details).toEqual({ field: 'edit' });
      // Other charities learn that one waits, and may send their own
      expect((await profile(known.id, otherCharity)).openEdits).toEqual([
        { requestId: null, status: 'pending', own: false },
      ]);
      await get(`/indigent-requests/${requestId}`, otherCharity).expect(404);

      // Changed directly meanwhile: the reviewer compares with today's value
      await patch(`/indigents/${known.id}`, reviewer, {
        occupation: 'خياطة',
        address: 'شارع النصر',
      }).expect(204);
      const seen = (
        await get(`/indigent-requests/${requestId}`, reviewer).expect(200)
      ).body;
      expect(seen).toMatchObject({
        type: 'edit',
        reason: 'تغير الوضع',
        nationalId: known.nationalId,
        fullName: known.fullName,
        before: {
          phones: known.phones,
          occupation: 'خياطة',
          types: [{ nameAr: 'أرامل' }],
          status: 'active',
        },
        after: {
          phones: [phone],
          occupation: null,
          types: [{ nameAr: other.nameAr }],
          status: 'moved',
        },
      });
      expect(Object.keys(seen.after)).not.toContain('fullName');

      const approved = await post(
        `/indigent-requests/${requestId}/approve`,
        reviewer,
        {},
      ).expect(200);
      expect(approved.body).toEqual({ indigentId: known.id });
      expect(await profile(known.id, owner)).toMatchObject({
        phones: [phone],
        occupation: null,
        types: [{ id: other.id }],
        status: 'moved',
        address: 'شارع النصر', // not in the request, so not touched
        openEdits: [],
      });
      // Looking back still shows what was replaced
      const decided = (await get(`/indigent-requests/${requestId}`, owner))
        .body;
      expect(decided.before).toMatchObject({
        phones: known.phones,
        occupation: 'خياطة',
      });
      const log = await t.prisma.auditLog.findMany({
        where: { entityId: known.id, action: 'indigent.updated' },
        orderBy: { id: 'asc' },
      });
      expect(log[1]).toMatchObject({
        before: { status: 'active' },
        after: { status: 'moved' },
      });

      const edits = (
        await get('/indigent-requests?type=edit&status=approved', owner)
      ).body;
      expect(edits.items).toMatchObject([{ id: requestId, type: 'edit' }]);
      expect(edits.items[0].fields.sort()).toEqual([
        'occupation',
        'phones',
        'status',
        'typeIds',
      ]);
    });

    it('sends an edit back to be completed', async () => {
      const known = await register();
      const { id } = (await ask(known.id, { address: 'قديم' }).expect(201))
        .body;
      await post(`/indigent-requests/${id}/request-changes`, reviewer, {
        note: 'أين؟',
      }).expect(204);
      expect((await profile(known.id, owner)).openEdits).toMatchObject([
        { requestId: id, status: 'changes_requested' },
      ]);
      expect((await profile(known.id, otherCharity)).openEdits).toEqual([]);

      // It is still open, so a second one has to wait
      const second = await ask(known.id, { address: 'غيره' }).expect(409);
      expect(second.body.details).toEqual({ field: 'edit' });

      const body = { changes: { address: 'شارع البحر' }, reason: 'انتقال' };
      await put(`/indigent-requests/${id}/edit`, otherCharity, body).expect(
        404,
      );
      await put(`/indigent-requests/${id}`, owner, person()).expect(404);
      await put(`/indigent-requests/${id}/edit`, owner, body).expect(204);
      await post(`/indigent-requests/${id}/reject`, reviewer, {
        note: 'لا',
      }).expect(204);
      expect((await profile(known.id, owner)).address).toBeNull();
    });

    it('lets reviewers edit directly, the National ID too', async () => {
      const known = await register();
      const taken = await register();
      const nationalId = newId().replace(/^\d{3}/, '275');
      await patch(`/indigents/${known.id}`, superAdmin, {
        nationalId,
        fullName: 'أسماء إبراهيم',
      }).expect(204);
      expect(await profile(known.id, owner)).toMatchObject({
        nationalId,
        birthDate: `1975-${nationalId.slice(3, 5)}-${nationalId.slice(5, 7)}`,
        phones: known.phones,
      });
      const found = await post('/indigents/search', owner, {
        q: 'اسماء ابراهيم',
      });
      expect(found.body.total).toBeGreaterThan(0);

      const clash = await patch(`/indigents/${known.id}`, reviewer, {
        nationalId: taken.nationalId,
      }).expect(409);
      expect(clash.body.details).toEqual({ field: 'nationalId.registered' });
      await patch(`/indigents/${known.id}`, owner, { address: 'x' }).expect(
        403,
      );
      await patch(`/indigents/${randomUUID()}`, reviewer, {}).expect(404);
    });

    it('refuses edits that change nothing, empty a required field or come from the platform', async () => {
      const known = await register();
      const same = await ask(known.id, { phones: known.phones }).expect(409);
      expect(same.body.details).toEqual({ field: 'noChanges' });
      await ask(known.id, { phones: [] }).expect(400);
      await ask(known.id, { typeIds: [] }).expect(400);
      await ask(known.id, { districtId: null }).expect(400);
      await ask(known.id, { address: 'x' }, superAdmin).expect(403);
      await ask(randomUUID(), { address: 'x' }).expect(404);
      // A charity cannot correct a National ID, so nothing is left to change
      const id = await ask(known.id, { nationalId: newId() }).expect(409);
      expect(id.body.details).toEqual({ field: 'noChanges' });
      const off = await t.prisma.district.create({
        data: { nameAr: 'م', nameKey: randomUUID(), isActive: false },
      });
      const gone = await ask(known.id, { districtId: off.id }).expect(409);
      expect(gone.body.details).toEqual({ field: 'listChoice' });
    });
  });

  it('finds a name whatever way its hamza is written, or with unseen marks', async () => {
    const tag = randomUUID().slice(0, 8);
    const body = person({ fullName: `مؤمن\u200f رئيس ${tag}` });
    await post('/indigents', reviewer, body).expect(201);
    for (const q of [
      `مؤمن رئيس ${tag}`,
      `مومن رييس ${tag}`,
      `\u202bمؤمن رييس ${tag}\u202c`,
    ]) {
      const found = await post('/indigents/search', owner, { q }).expect(200);
      expect(found.body.total).toBe(1);
    }
  });

  it('points a reviewer at people with the same phone or birth date and name', async () => {
    const known = person({ fullName: 'فتحي عبد الرحمن' });
    await post('/indigents', reviewer, known).expect(201);
    const id = await submit(
      person({ phones: [known.phones[0].replace(/^0/, '+20 ')] }),
    );
    const request = (await get(`/indigent-requests/${id}`, reviewer)).body;
    expect(request.similar).toEqual([
      expect.objectContaining({
        nationalId: known.nationalId,
        reason: 'phone',
      }),
    ]);
    // The charity is not told about other people
    expect((await get(`/indigent-requests/${id}`, owner)).body.similar).toEqual(
      [],
    );
  });

  it('knows a phone however its country code is typed', async () => {
    const local = newPhone();
    for (const phone of [`20${local.slice(1)}`, `+20 ${local.slice(1)}`]) {
      const known = person({ phones: [phone] });
      await post('/indigents', reviewer, known).expect(201);
      for (const q of [local, phone]) {
        const found = await post('/indigents/search', owner, { q }).expect(200);
        expect(
          found.body.items.map((i: { nationalId: string }) => i.nationalId),
        ).toContain(known.nationalId);
      }
    }
  });

  it('finds people by any spelling and filter, for charities too', async () => {
    const tag = randomUUID().slice(0, 8);
    const body = person({ fullName: `أسماء ${tag} مصطفى` });
    await post('/indigents', reviewer, body).expect(201);
    for (const q of [
      `اسماء ${tag} مصطفي`,
      body.nationalId.slice(0, 12),
      body.phones[0],
    ]) {
      const res = await post('/indigents/search', reviewer, { q }).expect(200);
      expect(
        res.body.items.map((i: { nationalId: string }) => i.nationalId),
      ).toContain(body.nationalId);
    }
    const none = await post('/indigents/search', reviewer, {
      q: tag,
      status: 'moved',
    });
    expect(none.body.total).toBe(0);
    const { districtId, typeIds } = choices;
    const typeId = typeIds[0];
    const filtered = { q: tag, districtId, typeId };
    const both = await post('/indigents/search', reviewer, filtered);
    expect(both.body.total).toBe(1);
    const other = await t.prisma.district.findFirstOrThrow({
      where: { id: { not: districtId } },
    });
    const elsewhere = { ...filtered, districtId: other.id };
    const empty = await post('/indigents/search', reviewer, elsewhere);
    expect(empty.body.total).toBe(0);
    const shared = await post('/indigents/search', owner, filtered).expect(200);
    expect(shared.body).toEqual(both.body);
  });

  it('sends lists in pages as long as asked, to print them', async () => {
    const fullName = `صفحة ${randomUUID().slice(0, 8)}`;
    for (let i = 0; i < 3; i++)
      await post('/indigents', reviewer, person({ fullName })).expect(201);
    const search = async (body: object) =>
      (await post('/indigents/search', owner, { q: fullName, ...body })).body;
    const all = await search({ size: 1000 });
    expect(all).toMatchObject({ total: 3, pageSize: 1000 });
    expect(all.items).toHaveLength(3);
    const second = await search({ size: 2, page: 2 });
    expect(second).toMatchObject({ total: 3, pageSize: 2 });
    expect(second.items).toEqual([all.items[2]]);
    await post('/indigents/search', owner, { size: 1001 }).expect(400);

    for (const [path, cookie] of [
      ['/indigent-requests', superAdmin],
      ['/abuse-reports', superAdmin],
      ['/charities', superAdmin],
      ['/admins', superAdmin],
      ['/audit-log', superAdmin],
      ['/fundraising', superAdmin],
      ['/aid', owner],
      ['/distributions', owner],
      [`/charities/${charityId}/users`, owner],
    ]) {
      const { body } = await get(`${path}?size=1`, cookie).expect(200);
      expect(body.pageSize, path).toBe(1);
      expect(body.items, path).toHaveLength(Math.min(1, body.total));
    }
  });

  it('looks for % and _ as they are written', async () => {
    const tag = randomUUID().slice(0, 8);
    const name = `نسبة ${tag} 5% أ_ب`;
    await post('/indigents', reviewer, person({ fullName: name })).expect(201);
    const total = async (q: string) =>
      (await post('/indigents/search', owner, { q }).expect(200)).body.total;
    expect(await total(`${tag} 5%`)).toBe(1);
    expect(await total(`${tag} 5% أ_ب`)).toBe(1);
    for (const q of [`${tag}%أ`, `${tag}_5`, `${tag}\\`])
      expect(await total(q)).toBe(0);
  });

  it('refuses bad data and people without the right role', async () => {
    const bad = await post(
      '/indigent-requests',
      owner,
      person({
        nationalId: '29913013100118',
        phones: [],
        typeIds: [],
      }),
    ).expect(400);
    expect(bad.body.details.map((d: { path: string }) => d.path)).toEqual([
      'nationalId',
      'phones',
      'typeIds',
    ]);
    const id = await submit(person());
    await post(`/indigent-requests/${id}/approve`, owner, {}).expect(403);
    await post('/indigents', owner, person()).expect(403);
    await post('/indigent-requests', superAdmin, person()).expect(403);
    const plain = await createUser(t.prisma, { role: 'admin' });
    const plainCookie = await login(t, plain.username);
    await get('/indigent-requests', plainCookie).expect(403);
  });

  it('finds a name by some of its words, in any order', async () => {
    const tag = randomUUID().slice(0, 8);
    const name = `كريم عبد الله سيد ${tag}`;
    await post('/indigents', reviewer, person({ fullName: name })).expect(201);
    const total = async (q: string) =>
      (await post('/indigents/search', owner, { q }).expect(200)).body.total;
    for (const q of [`كريم سيد ${tag}`, `${tag} سيد  كريم`, `كري ${tag}`])
      expect(await total(q)).toBe(1);
    // Every word has to be there
    expect(await total(`كريم حسن ${tag}`)).toBe(0);
  });

  describe('import', () => {
    const upload = (
      path: string,
      file: Buffer,
      cookie = superAdmin,
      fields: Record<string, string> = {},
    ) =>
      t
        .http()
        .post(`/api/indigents/import${path}`)
        .set('Cookie', cookie)
        .field(fields)
        .attach('file', file, 'list.csv');
    const template = async (format: string) =>
      (
        await get(`/indigents/import/template/${format}`, superAdmin)
          .buffer(true)
          .parse((res, done) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => done(null, Buffer.concat(chunks)));
          })
          .expect(200)
      ).body as Buffer;

    it('adds the new rows of a filled template and reports the rest', async () => {
      const registered = person();
      await post('/indigents', reviewer, registered).expect(201);
      const waiting = person();
      await submit(waiting);
      const fresh = newId();
      const line = (id: string, name = 'سعيد إبراهيم') =>
        `${id},${name},1012345678,أرامل / فقراء,الدهار,,متزوج,2,,\n`;
      const file = Buffer.concat([
        await template('csv'),
        Buffer.from(
          line(fresh) +
            line(registered.nationalId, 'اسم آخر') +
            line(waiting.nationalId) +
            line(fresh) +
            line('123') +
            `${newId()},سعيد,,طلبة,المريخ\n`,
        ),
      ]);

      const expected = {
        accepted: 1,
        skipped: [
          { row: 3, reason: 'registered' },
          { row: 4, reason: 'pending' },
          { row: 5, reason: 'repeated' },
          { row: 6, reason: 'invalid', problems: ['nationalId'] },
          { row: 7, reason: 'invalid', problems: ['districtId', 'typeIds'] },
        ],
        unknown: { districts: ['المريخ'], types: ['طلبة'] },
      };
      const checked = await upload('/check', file).expect(200);
      expect(checked.body).toMatchObject(expected);
      expect((await lookup(fresh, owner)).result).toBe('none');

      const done = await upload('', file, superAdmin, {
        charityId,
      }).expect(200);
      expect(done.body).toMatchObject(expected);

      const row = await t.prisma.indigent.findUniqueOrThrow({
        where: { nationalId: fresh },
        include: { types: true },
      });
      expect(row).toMatchObject({
        phones: ['01012345678'],
        maritalStatus: 'married',
        createdByCharityId: charityId,
        districtId: choices.districtId,
      });
      expect(row.types).toHaveLength(2);
      expect(row.dependentsCount).toBe(2);
      const untouched = await t.prisma.indigent.findUniqueOrThrow({
        where: { nationalId: registered.nationalId },
      });
      expect(untouched.fullName).toBe(registered.fullName);
      expect(
        await t.prisma.auditLog.count({
          where: { entityId: row.id, action: 'indigent.created' },
        }),
      ).toBe(1);

      const twice = await upload('/check', file).expect(200);
      expect(twice.body.accepted).toBe(0);
    });

    it('serves an Excel template with the same columns and the current lists', async () => {
      const served = await template('xlsx');
      const heads = (await readSheet(served))[0];
      const csv = (await template('csv')).toString().replace('\ufeff', '');
      expect(heads).toEqual(csv.trim().split(','));
      const lists = await readSheet(served, 'القوائم');
      expect(lists.map((row) => row[0])).toContain('الدهار');
      expect(lists.map((row) => row[1])).toContain('أرامل');
      const empty = await upload('/check', served).expect(400);
      expect(empty.body).toMatchObject({
        code: 'BAD_FILE',
        details: { reason: 'empty' },
      });
    });

    it('is for the super admin only, up to 5 MB', async () => {
      const file = await template('csv');
      await upload('/check', file, reviewer).expect(403);
      await upload('/check', file, owner).expect(403);
      await get('/indigents/import/template/csv', reviewer).expect(403);
      const big = await upload('/check', Buffer.alloc(5 * 1024 * 1024 + 1));
      expect(big.status).toBe(413);
      expect(big.body.code).toBe('FILE_TOO_LARGE');
    });
  });

  it('finds a name with عبد whether it is written as one word or two', async () => {
    const tag = `اختبار${randomInt(1e9)}`;
    for (const name of ['عبد الله', 'عبدالله'])
      await post(
        '/indigents',
        superAdmin,
        person({ fullName: `${tag} ${name} سيد` }),
      ).expect(201);
    const names = async (q: string) =>
      (
        await post('/indigents/search', owner, { q }).expect(200)
      ).body.items.map((p: { fullName: string }) => p.fullName);
    for (const q of [`${tag} عبد الله`, `${tag} عبدالله س`, `${tag} عبد`])
      expect(await names(q)).toHaveLength(2);
    // Shown as it was written
    expect((await names(`${tag} عبد الله`)).sort()).toEqual(
      [`${tag} عبد الله سيد`, `${tag} عبدالله سيد`].sort(),
    );
    expect(await names(`${tag} عبد الرحمن`)).toHaveLength(0);
  });
});
