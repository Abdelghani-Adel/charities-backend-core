import { randomInt, randomUUID } from 'node:crypto';
import { today } from '../src/common/fields.js';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
} from './helpers.js';

const inDays = (days: number) =>
  new Date(Date.parse(today()) + days * 86_400_000).toISOString().slice(0, 10);

describe('Distribution days (e2e)', () => {
  let t: TestApp;
  let owner: string;
  let employee: string;
  let stranger: string;
  let admin: string;
  let category: string;

  beforeAll(async () => {
    t = await createTestApp();
    const signIn = async (opts: Parameters<typeof createUser>[1]) =>
      login(t, (await createUser(t.prisma, opts)).username);
    const charityId = (await createCharity(t.prisma)).id;
    owner = await signIn({ role: 'charity_owner', charityId });
    employee = await signIn({ role: 'charity_employee', charityId });
    stranger = await signIn({
      role: 'charity_owner',
      charityId: (await createCharity(t.prisma)).id,
    });
    admin = await signIn({ role: 'admin', grants: ['audit_view'] });
    const name = `فئة ${randomUUID()}`;
    category = (
      await t.prisma.aidCategory.create({
        data: {
          nameAr: name,
          nameKey: name,
          unitType: 'quantity',
          duplicateWindowDays: 14,
        },
      })
    ).id;
  });
  afterAll(async () => {
    await t.app.close();
  });

  const get = (path: string, cookie = owner) =>
    t.http().get(`/api/distributions${path}`).set('Cookie', cookie);
  const post = (path: string, body: object, cookie = owner) =>
    t.http().post(`/api/distributions${path}`).set('Cookie', cookie).send(body);
  const put = (path: string, body: object, cookie = owner) =>
    t.http().put(`/api/distributions${path}`).set('Cookie', cookie).send(body);

  const person = async (extra: object = {}) =>
    t.prisma.indigent.create({
      data: {
        nationalId: String(randomInt(1e13, 9e13)),
        fullName: 'سعيد إبراهيم',
        searchName: 'سعيد ابراهيم',
        birthDate: new Date('1978-11-02'),
        gender: 'male',
        ...extra,
      },
    });
  const details = (overrides: object = {}) => ({
    name: 'كراتين رمضان',
    date: today(),
    place: 'مقر الجمعية',
    categoryId: category,
    value: 2,
    stock: 10,
    description: 'كرتونة',
    visibility: 'public',
    ...overrides,
  });
  const prepare = async (people: string[], overrides: object = {}) => {
    const { id } = (await post('', details(overrides)).expect(201)).body;
    if (people.length)
      await post(`/${id}/people`, { indigentIds: people }).expect(200);
    return id as string;
  };
  const receive = (
    id: string,
    who: string,
    body: object = {},
    cookie = employee,
  ) => post(`/${id}/people/${who}/receive`, body, cookie);
  const field = (res: { body: { details?: { field?: string } } }) =>
    res.body.details?.field;
  const giveElsewhere = (indigentId: string, visibility = 'public') =>
    t
      .http()
      .post('/api/aid')
      .set('Cookie', stranger)
      .send({
        categoryId: category,
        value: 1,
        aidDate: inDays(-3),
        visibility,
        people: [{ indigentId }],
      })
      .expect(201);

  it('goes from the list to the results', async () => {
    const [first, second] = [await person(), await person()];
    const id = await prepare([first.id, second.id]);
    expect(
      (await post(`/${id}/people`, { indigentIds: [first.id] })).body,
    ).toEqual({ added: 0, already: 1 });

    const { aidId } = (await receive(id, first.id).expect(201)).body;
    expect(
      await t.prisma.aid.findUniqueOrThrow({ where: { id: aidId } }),
    ).toMatchObject({
      indigentId: first.id,
      categoryId: category,
      description: 'كرتونة',
      visibility: 'public',
      batchId: id,
      duplicateOverrideReason: null,
    });
    expect((await get(`/${id}`, employee).expect(200)).body).toMatchObject({
      started: true,
      listed: 2,
      received: 1,
      given: 2,
      stock: 10,
      recent: 0,
      undecided: 0,
    });

    const found = await post(
      `/${id}/people/search`,
      { q: first.nationalId },
      employee,
    ).expect(200);
    expect(found.body).toMatchObject({
      total: 1,
      items: [
        {
          indigent: { id: first.id },
          received: { by: 'Test user', aid: { id: aidId, quantity: 2 } },
          recent: [],
        },
      ],
    });
    const sheet = (await get(`/${id}/sheet?state=waiting`).expect(200)).body;
    expect(sheet.distribution.name).toBe('كراتين رمضان');
    expect(sheet.people).toMatchObject([
      { indigent: { id: second.id }, received: null },
    ]);

    // Those already given cannot be taken off the list, nor what they got changed
    const taken = await post(`/${id}/people/remove`, {
      indigentIds: [first.id],
    }).expect(409);
    expect(field(taken)).toBe('distributionReceived');
    expect(field(await put(`/${id}`, details({ value: 3 })).expect(409))).toBe(
      'distributionStarted',
    );
    await put(`/${id}`, details({ name: 'اسم آخر', stock: 20 })).expect(204);
    expect(
      field(await put(`/${id}/status`, { status: 'cancelled' }).expect(409)),
    ).toBe('distributionStarted');

    await put(`/${id}/status`, { status: 'closed' }).expect(204);
    expect(field(await receive(id, second.id).expect(409))).toBe(
      'distributionEnded',
    );
    const closed = (await get('?status=closed').expect(200)).body;
    expect(closed.counts.closed).toBe(1);
    expect(closed.items).toMatchObject([
      { id, name: 'اسم آخر', listed: 2, received: 1 },
    ]);
    await put(`/${id}/status`, { status: 'open' }).expect(204);
    await receive(id, second.id).expect(201);
  });

  it('gives each person once, however many employees tap', async () => {
    const { id: who } = await person();
    const id = await prepare([who]);
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => receive(id, who)),
    );
    expect(answers.map((a) => a.status).sort((x, y) => x - y)).toEqual([
      201, 409, 409, 409, 409,
    ]);
    expect(await t.prisma.aid.count({ where: { indigentId: who } })).toBe(1);
  });

  it('puts someone back in the queue when their aid is cancelled', async () => {
    const { id: who } = await person();
    const id = await prepare([who]);
    const { aidId } = (await receive(id, who).expect(201)).body;
    await t
      .http()
      .post(`/api/aid/${aidId}/cancel`)
      .set('Cookie', employee)
      .send({ reason: 'خطأ' })
      .expect(204);
    expect((await get(`/${id}`)).body).toMatchObject({ received: 0, given: 0 });
    await receive(id, who).expect(201);
    expect((await get(`/${id}`)).body).toMatchObject({ received: 1, given: 2 });
  });

  it('keeps its figures when the aid it gave is corrected', async () => {
    const { id: who } = await person();
    const id = await prepare([who]);
    const { aidId } = (await receive(id, who).expect(201)).body;
    const correct = (changes: object) =>
      t
        .http()
        .put(`/api/aid/${aidId}`)
        .set('Cookie', owner)
        .send({
          categoryId: category,
          value: 2,
          aidDate: today(),
          visibility: 'public',
          description: 'كرتونة',
          ...changes,
        });
    const name = `فئة ${randomUUID()}`;
    const other = await t.prisma.aidCategory.create({
      data: { nameAr: name, nameKey: name, unitType: 'money' },
    });
    for (const changes of [
      { categoryId: other.id },
      { value: 3 },
      { aidDate: inDays(-1) },
      { visibility: 'private' },
    ])
      expect(field(await correct(changes).expect(409))).toBe(
        'distributionStarted',
      );
    await correct({ notes: 'استلمها ابنه' }).expect(204);
    expect(
      await t.prisma.aid.findUniqueOrThrow({ where: { id: aidId } }),
    ).toMatchObject({ notes: 'استلمها ابنه', categoryId: category });
    expect((await get(`/${id}`)).body).toMatchObject({ received: 1, given: 2 });
  });

  it('flags recent aid beforehand and takes a reason for several at once', async () => {
    const people = await Promise.all([1, 2, 3, 4].map(() => person()));
    const [a, b, late, secret] = people.map((one) => one.id);
    await giveElsewhere(a);
    await giveElsewhere(b);
    await giveElsewhere(secret, 'private');
    const id = await prepare([a, b, late, secret]);
    // Another charity's private aid must not show, not even as a flag
    expect((await get(`/${id}`)).body).toMatchObject({
      recent: 2,
      undecided: 2,
    });
    const flagged = await post(`/${id}/people/search`, { state: 'recent' });
    expect(flagged.body.total).toBe(2);
    expect(flagged.body.items[0].recent).toHaveLength(1);

    const reason = 'أسر كبيرة';
    await post(`/${id}/people/reason`, { indigentIds: [a, b], reason }).expect(
      204,
    );
    expect((await get(`/${id}`)).body).toMatchObject({
      recent: 2,
      undecided: 0,
    });
    const { aidId } = (await receive(id, a).expect(201)).body;
    expect(
      (await t.prisma.aid.findUniqueOrThrow({ where: { id: aidId } }))
        .duplicateOverrideReason,
    ).toBe(reason);

    // Helped by someone else after the list was made: asked at the door
    await giveElsewhere(late);
    const warned = await receive(id, late).expect(409);
    expect(warned.body).toMatchObject({
      code: 'DUPLICATE_AID',
      details: { warnings: [{ indigentId: late }] },
    });
    await receive(id, late, { reason: 'حالة عاجلة' }).expect(201);
    await receive(id, secret).expect(201);
  });

  it('adds everyone who matches the filters, active people only', async () => {
    const name = `حي ${randomUUID()}`;
    const { id: districtId } = await t.prisma.district.create({
      data: { nameAr: name, nameKey: name },
    });
    await person({ districtId });
    await person({ districtId });
    await person({ districtId, status: 'deceased' });
    const id = await prepare([]);
    const add = () => post(`/${id}/people/matching`, { districtId });
    expect((await add().expect(200)).body).toEqual({ added: 2, already: 0 });
    expect((await add().expect(200)).body).toEqual({ added: 0, already: 2 });
  });

  it('tells its own charity who is already on it', async () => {
    const name = `حي ${randomUUID()}`;
    const { id: districtId } = await t.prisma.district.create({
      data: { nameAr: name, nameKey: name },
    });
    const [on, off] = [
      await person({ districtId }),
      await person({ districtId }),
    ];
    const id = await prepare([on.id]);
    const search = async (body: object, cookie = owner) =>
      t
        .http()
        .post('/api/indigents/search')
        .set('Cookie', cookie)
        .send({ districtId, ...body });
    const listed = async (cookie: string) =>
      Object.fromEntries(
        (await search({ distributionId: id }, cookie)).body.items.map(
          (one: { id: string; listed: boolean }) => [one.id, one.listed],
        ),
      );
    expect(await listed(owner)).toEqual({ [on.id]: true, [off.id]: false });
    // Another charity learns nothing from the id
    expect(await listed(stranger)).toEqual({ [on.id]: false, [off.id]: false });
    expect((await search({ distributionId: id }, admin)).status).toBe(403);
    expect((await search({})).body.items[0]).not.toHaveProperty('listed');
  });

  it('waits for its day', async () => {
    const { id: who } = await person();
    const id = await prepare([who], { date: inDays(3) });
    expect((await get(`/${id}`)).body.started).toBe(false);
    expect(field(await receive(id, who).expect(409))).toBe('distributionEarly');
    await post(`/${id}/people/remove`, { indigentIds: [who] }).expect(204);
    await put(`/${id}/status`, { status: 'cancelled' }).expect(204);
    await post(`/${id}/people`, { indigentIds: [who] }).expect(409);
  });

  it('goes on for as many days as it takes', async () => {
    const people = await Promise.all([1, 2, 3].map(() => person()));
    const [paper, now, early] = people.map((one) => one.id);
    const id = await prepare([paper, now, early], { date: inDays(-2) });
    const dayOf = async (res: { body: { aidId: string } }) =>
      (
        await t.prisma.aid.findUniqueOrThrow({ where: { id: res.body.aidId } })
      ).aidDate
        .toISOString()
        .slice(0, 10);
    // Each person's aid has the day they came, today unless said otherwise
    expect(await dayOf(await receive(id, now).expect(201))).toBe(today());
    const entered = await receive(id, paper, { day: inDays(-1) }).expect(201);
    expect(await dayOf(entered)).toBe(inDays(-1));

    const before = await receive(id, early, { day: inDays(-3) }).expect(409);
    expect(field(before)).toBe('distributionEarly');
    await receive(id, early, { day: inDays(1) }).expect(400);
    expect((await get(`/${id}`)).body).toMatchObject({
      received: 2,
      given: 4,
      days: [
        { date: inDays(-1), received: 1 },
        { date: today(), received: 1 },
      ],
    });
  });

  it('lets employees mark people but not prepare, and nobody else in', async () => {
    const { id: who } = await person();
    const id = await prepare([who]);
    await post('', details(), employee).expect(403);
    await post(`/${id}/people`, { indigentIds: [who] }, employee).expect(403);
    await put(`/${id}/status`, { status: 'closed' }, employee).expect(403);
    await get(`/${id}`, stranger).expect(404);
    await receive(id, who, {}, stranger).expect(404);
    await receive(id, (await person()).id).expect(404); // not on the list
    await post(`/${id}/people/search`, {}, stranger).expect(404);
    await get('', admin).expect(403);
  });

  it('keeps a private distribution out of the audit log of admins who may not know', async () => {
    const shown = await prepare([]);
    const hidden = await prepare([], { visibility: 'private' });
    const { body } = await t
      .http()
      .get('/api/audit-log?group=distributions')
      .set('Cookie', admin)
      .expect(200);
    const rows = await t.prisma.auditLog.findMany({
      where: { entityId: { in: [shown, hidden] } },
    });
    const entryOf = (id: string) => {
      const row = rows.find((one) => one.entityId === id)!;
      return body.items.find((i: { id: string }) => i.id === String(row.id));
    };
    expect(entryOf(shown)).toMatchObject({
      hidden: false,
      subject: { nameAr: 'كراتين رمضان' },
    });
    expect(entryOf(hidden)).toMatchObject({ hidden: true, changes: [] });
  });
});
