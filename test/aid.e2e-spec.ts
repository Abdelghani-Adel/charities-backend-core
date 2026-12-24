import { randomInt, randomUUID } from 'node:crypto';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
} from './helpers.js';

/** YYYY-MM-DD, some days before today */
const daysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

describe('Aid (e2e)', () => {
  let t: TestApp;
  let owner: string;
  let ownCharity: string;
  let other: string;
  let admin: string;
  let viewer: string;
  let reviewer: string;
  let fullReviewer: string;
  let food: string;
  let money: string;

  beforeAll(async () => {
    t = await createTestApp();
    const signIn = async (opts: Parameters<typeof createUser>[1]) =>
      login(t, (await createUser(t.prisma, opts)).username);
    ownCharity = (await createCharity(t.prisma)).id;
    owner = await signIn({ role: 'charity_owner', charityId: ownCharity });
    other = await signIn({
      role: 'charity_employee',
      charityId: (await createCharity(t.prisma)).id,
    });
    admin = await signIn({ role: 'admin' });
    viewer = await signIn({ role: 'admin', grants: ['reports_view_all'] });
    reviewer = await signIn({ role: 'admin', grants: ['indigents_review'] });
    fullReviewer = await signIn({
      role: 'admin',
      grants: ['indigents_review', 'reports_view_all'],
    });
    const category = async (unitType: 'money' | 'quantity') => {
      const name = `فئة ${randomUUID()}`;
      const data = { nameAr: name, nameKey: name, unitType };
      return (
        await t.prisma.aidCategory.create({
          data: { ...data, duplicateWindowDays: 14 },
        })
      ).id;
    };
    food = await category('quantity');
    money = await category('money');
  });
  afterAll(async () => {
    await t.app.close();
  });

  const get = (path: string, cookie: string) =>
    t.http().get(`/api${path}`).set('Cookie', cookie);
  const post = (path: string, cookie: string, body: object) =>
    t.http().post(`/api${path}`).set('Cookie', cookie).send(body);
  const person = async () =>
    (
      await t.prisma.indigent.create({
        data: {
          nationalId: String(randomInt(1e13, 9e13)),
          fullName: 'سعيد إبراهيم',
          searchName: 'سعيد ابراهيم',
          birthDate: new Date('1978-11-02'),
          gender: 'male',
        },
      })
    ).id;
  const aid = (people: (string | object)[], overrides: object = {}) => ({
    categoryId: food,
    value: 1,
    description: 'كرتونة',
    aidDate: daysAgo(0),
    visibility: 'public',
    people: people.map((p) => (typeof p === 'string' ? { indigentId: p } : p)),
    ...overrides,
  });
  const history = async (id: string, cookie: string) =>
    (await get(`/indigents/${id}/aid`, cookie).expect(200)).body;

  it('records one aid per person and warns for each who had the same', async () => {
    const [first, second, third] = [
      await person(),
      await person(),
      await person(),
    ];
    await post('/aid', other, aid([first], { aidDate: daysAgo(14) })).expect(
      201,
    );
    // Outside the window, and of another category: neither counts
    await post('/aid', other, aid([second], { aidDate: daysAgo(15) })).expect(
      201,
    );
    await post('/aid', other, aid([second], { categoryId: money })).expect(201);

    const warned = await post('/aid', owner, aid([first, second, third]));
    expect(warned.status).toBe(409);
    expect(warned.body).toMatchObject({
      code: 'DUPLICATE_AID',
      details: {
        days: 14,
        warnings: [
          {
            indigentId: first,
            aid: [{ aidDate: daysAgo(14), quantity: 1, amount: null }],
          },
        ],
      },
    });
    expect((await history(third, owner)).total).toBe(0); // nothing was saved

    const blank = { indigentId: first, reason: '  ' };
    await post('/aid', owner, aid([blank, second])).expect(409);
    const reason = 'أسرة كبيرة';
    const saved = await post(
      '/aid',
      owner,
      aid([
        { indigentId: first, reason },
        { indigentId: second, reason: 'لا داعي' },
        third,
      ]),
    ).expect(201);
    expect(
      saved.body.records.map((r: { warned: boolean }) => r.warned),
    ).toEqual([true, false, false]);

    const rows = await t.prisma.aid.findMany({
      where: {
        id: { in: saved.body.records.map((r: { id: string }) => r.id) },
      },
    });
    const reasonOf = (id: string) =>
      rows.find((r) => r.indigentId === id)?.duplicateOverrideReason;
    expect([first, second, third].map(reasonOf)).toEqual([reason, null, null]);
    expect(new Set(rows.map((r) => r.batchId)).size).toBe(1);
    expect(
      await t.prisma.auditLog.count({
        where: {
          action: 'aid.recorded',
          entityId: { in: rows.map((r) => r.id) },
        },
      }),
    ).toBe(3);

    // The reason stays with the charity that wrote it and the platform
    const reasons = async (cookie: string) =>
      (await history(first, cookie)).items.map(
        (i: { duplicateOverrideReason: string | null }) =>
          i.duplicateOverrideReason,
      );
    expect(await reasons(owner)).toEqual([reason, null]);
    expect(await reasons(admin)).toEqual([reason, null]);
    expect(await reasons(other)).toEqual([null, null]);
  });

  it('never shows or hints at private aid to another charity', async () => {
    const id = await person();
    const secret = aid([id], { visibility: 'private', aidDate: daysAgo(2) });
    await post('/aid', owner, secret).expect(201);

    expect(await history(id, other)).toMatchObject({ total: 0, items: [] });
    expect((await history(id, admin)).total).toBe(0);
    expect((await history(id, owner)).total).toBe(1);
    expect((await history(id, viewer)).total).toBe(1);
    // No warning for the other charity, but one for the charity's own
    await post('/aid', other, aid([id])).expect(201);
    const own = await post('/aid', owner, aid([id])).expect(409);
    expect(own.body.details.warnings[0].aid).toHaveLength(2);
    // A second warning for the other charity lists its own public aid only
    const theirs = await post('/aid', other, aid([id])).expect(409);
    expect(theirs.body.details.warnings[0].aid).toHaveLength(1);
  });

  it('warns about aid given after the date of aid entered late', async () => {
    const id = await person();
    await post('/aid', owner, aid([id])).expect(201);
    await post('/aid', owner, aid([id], { aidDate: daysAgo(5) })).expect(409);
  });

  it("lists the charity's own aid with filters and the money given", async () => {
    const id = await person();
    const given = (value: number, overrides: object) =>
      post(
        '/aid',
        owner,
        aid([{ indigentId: id, reason: 'x' }], {
          categoryId: money,
          value,
          ...overrides,
        }),
      ).expect(201);
    await given(1500.5, { aidDate: '2025-02-28' });
    await given(500, { aidDate: '2025-02-01', visibility: 'private' });
    await given(70, { aidDate: '2025-03-01' });

    const list = async (query: string, cookie = owner) =>
      (await get(`/aid?${query}`, cookie).expect(200)).body;
    const february = await list('month=2025-02');
    expect(february).toMatchObject({ total: 2, money: 2000.5 });
    expect(february.items[0]).toMatchObject({
      aidDate: '2025-02-28',
      amount: 1500.5,
      quantity: null,
      indigent: { id },
      recordedBy: 'Test user',
    });
    expect(
      await list(`month=2025-02&visibility=private&categoryId=${money}`),
    ).toMatchObject({ total: 1, money: 500 });
    expect((await list('month=2025-02', other)).total).toBe(0);

    const served = async (cookie: string) =>
      (
        await post('/indigents/search', cookie, { served: true }).expect(200)
      ).body.items.map((i: { id: string }) => i.id);
    expect(await served(owner)).toContain(id);
    expect(await served(other)).not.toContain(id);
    await post('/indigents/search', admin, { served: true }).expect(403);
  });

  const put = (path: string, cookie: string, body: object) =>
    t.http().put(`/api${path}`).set('Cookie', cookie).send(body);
  const record = async (id: string, cookie: string, overrides: object = {}) =>
    (await post('/aid', cookie, aid([id], overrides)).expect(201)).body
      .records[0].id as string;
  const correction = (overrides: object = {}) => {
    const { people: _, ...body } = aid([]);
    return { ...body, ...overrides };
  };

  it('corrects a saved record, warning again only when the category or date moves', async () => {
    const id = await person();
    await record(id, other, { aidDate: daysAgo(20) });
    const mine = await record(id, owner);

    // Its own record never warns about itself, and a new amount needs no check
    await put(`/aid/${mine}`, owner, correction({ value: 3 })).expect(204);
    await put(`/aid/${mine}`, owner, correction({ value: 3 })).expect(204);
    const closer = correction({ value: 3, aidDate: daysAgo(10) });
    const warned = await put(`/aid/${mine}`, owner, closer).expect(409);
    expect(warned.body).toMatchObject({
      code: 'DUPLICATE_AID',
      details: { warnings: [{ indigentId: id, aid: [{ quantity: 1 }] }] },
    });
    await put(`/aid/${mine}`, owner, {
      ...closer,
      reason: 'حالة طارئة',
    }).expect(204);
    // The reason stays while category and date do
    await put(`/aid/${mine}`, owner, { ...closer, notes: 'x' }).expect(204);
    const row = () => t.prisma.aid.findUniqueOrThrow({ where: { id: mine } });
    expect(await row()).toMatchObject({
      duplicateOverrideReason: 'حالة طارئة',
      notes: 'x',
    });
    // Another category moves the value to its own column and drops the reason
    await put(
      `/aid/${mine}`,
      owner,
      correction({ categoryId: money, value: 250.5 }),
    ).expect(204);
    expect(await row()).toMatchObject({
      quantity: null,
      duplicateOverrideReason: null,
      notes: null,
    });
    expect((await row()).amount?.toNumber()).toBe(250.5);

    const log = await t.prisma.auditLog.findMany({
      where: { entityId: mine, action: 'aid.corrected' },
      orderBy: { id: 'asc' },
    });
    expect(log).toHaveLength(4); // the one without a change is not logged
    expect(log[0]).toMatchObject({
      before: { quantity: 1 },
      after: { quantity: 3 },
    });
  });

  it('keeps cancelled aid in the lists, but out of warnings and totals', async () => {
    const id = await person();
    const given = { categoryId: money, value: 400 };
    const mine = await record(id, owner, given);
    await post(`/aid/${mine}/cancel`, owner, { reason: ' ' }).expect(400);
    await post(`/aid/${mine}/cancel`, owner, { reason: 'خطأ' }).expect(204);

    expect((await history(id, owner)).items).toMatchObject([
      { id: mine, status: 'cancelled', cancelReason: 'خطأ' },
    ]);
    // Others see that it was cancelled, not why
    expect((await history(id, other)).items).toMatchObject([
      { id: mine, status: 'cancelled', cancelReason: null },
    ]);
    const list = (
      await get(`/aid?categoryId=${money}&status=cancelled`, owner).expect(200)
    ).body;
    expect(list).toMatchObject({ money: 0, cancelled: list.total });
    expect(list.items.map((i: { id: string }) => i.id)).toContain(mine);
    const served = await post('/indigents/search', owner, { served: true });
    expect(served.body.items.map((i: { id: string }) => i.id)).not.toContain(
      id,
    );

    await record(id, other, given); // no warning any more
    const again = await post(`/aid/${mine}/cancel`, owner, { reason: 'x' });
    expect(again.status).toBe(409);
    expect(again.body.details).toEqual({ field: 'aid' });
    await put(`/aid/${mine}`, owner, correction()).expect(409);
  });

  it("keeps another charity's aid out of reach, and private aid hidden throughout", async () => {
    const id = await person();
    const secret = await record(id, owner, { visibility: 'private' });
    for (const cookie of [other, admin, viewer]) {
      const status = cookie === other ? 404 : 403;
      await put(`/aid/${secret}`, cookie, correction()).expect(status);
      await post(`/aid/${secret}/cancel`, cookie, { reason: 'x' }).expect(
        status,
      );
    }
    const hidden = async () => {
      for (const cookie of [other, admin])
        expect(await history(id, cookie)).toMatchObject({
          total: 0,
          items: [],
        });
      expect((await history(id, viewer)).total).toBe(1);
    };
    await put(
      `/aid/${secret}`,
      owner,
      correction({ visibility: 'private', value: 2 }),
    ).expect(204);
    await hidden();
    await post(`/aid/${secret}/cancel`, owner, { reason: 'x' }).expect(204);
    await hidden();
  });

  /** Moves the recording more than a day back, when its charity can only ask */
  const lock = (id: string, hours = 25) =>
    t.prisma.aid.update({
      where: { id },
      data: { createdAt: new Date(Date.now() - hours * 3_600_000) },
    });
  const ask = (cookie: string, body: object) =>
    post('/indigent-requests/aid', cookie, body);
  const decide = (id: string, verb: string, cookie: string, note?: string) =>
    post(`/indigent-requests/${id}/${verb}`, cookie, { note });
  const conflict = async (sent: ReturnType<typeof ask>, field: string) => {
    const res = await sent;
    expect(res.status).toBe(409);
    expect(res.body.details).toEqual({ field });
  };

  it('needs a request 24 hours after recording, which a reviewer approves', async () => {
    const id = await person();
    const mine = await record(id, owner);
    const change = {
      type: 'aid_correct',
      aidId: mine,
      changes: correction({ value: 5 }),
      reason: 'خطأ في العدد',
    };
    // Directly until then, by request only after
    await conflict(ask(owner, change), 'aidUnlocked');
    await lock(mine, 23);
    await put(`/aid/${mine}`, owner, correction({ value: 2 })).expect(204);
    await lock(mine);
    await conflict(
      put(`/aid/${mine}`, owner, correction({ value: 5 })),
      'aidLocked',
    );
    await conflict(
      post(`/aid/${mine}/cancel`, owner, { reason: 'x' }),
      'aidLocked',
    );

    await ask(owner, { ...change, reason: ' ' }).expect(400);
    await ask(other, change).expect(404);
    await ask(reviewer, change).expect(403);
    await conflict(
      ask(owner, { ...change, changes: correction({ value: 2 }) }),
      'noChanges',
    );
    const { id: request } = (await ask(owner, change).expect(201)).body;
    await conflict(
      ask(owner, { type: 'aid_cancel', aidId: mine, reason: 'x' }),
      'aidRequest',
    );

    // Nothing changed yet; only its charity sees that a request is open
    const [own] = (await history(id, owner)).items;
    expect(own).toMatchObject({
      quantity: 2,
      locked: true,
      request: { id: request, status: 'pending' },
    });
    expect((await history(id, other)).items[0].request).toBeNull();
    await get(`/indigent-requests/${request}`, other).expect(404);
    await get(`/indigent-requests/${request}`, admin).expect(403);
    const seen = await get(`/indigent-requests/${request}`, reviewer);
    expect(seen.body).toMatchObject({
      type: 'aid_correct',
      fullName: 'سعيد إبراهيم',
      fields: ['quantity'],
      reason: 'خطأ في العدد',
      before: { quantity: 2 },
      after: { quantity: 5 },
      aid: { id: mine, quantity: 2 },
      similar: [],
    });

    // Returned, completed, approved
    await decide(request, 'request-changes', reviewer, 'كم؟').expect(204);
    await conflict(ask(owner, change), 'aidRequest');
    const again = { ...change, changes: correction({ value: 6 }) };
    await put(`/indigent-requests/${request}/aid`, owner, again).expect(204);
    await decide(request, 'approve', owner).expect(403);
    await decide(request, 'approve', reviewer).expect(200);
    await decide(request, 'approve', reviewer).expect(409);
    expect((await history(id, owner)).items[0]).toMatchObject({
      quantity: 6,
      request: null,
    });
    const actions = await t.prisma.auditLog.findMany({
      where: { entityId: { in: [mine, request] } },
      orderBy: { id: 'asc' },
      select: { action: true },
    });
    expect(actions.map((a) => a.action)).toEqual([
      'aid.recorded',
      'aid.corrected',
      'aid_request.submitted',
      'aid_request.changes_requested',
      'aid_request.resubmitted',
      'aid_request.approved',
      'aid.corrected',
    ]);
  });

  it('cancels older aid once approved, and leaves it when rejected', async () => {
    const id = await person();
    const mine = await record(id, owner);
    await lock(mine);
    const cancel = { type: 'aid_cancel', aidId: mine, reason: 'سجلت مرتين' };
    const first = (await ask(owner, cancel).expect(201)).body.id;
    await decide(first, 'reject', reviewer, 'غير صحيح').expect(204);
    expect((await history(id, owner)).items[0].status).toBe('active');
    const second = (await ask(owner, cancel).expect(201)).body.id;
    await decide(second, 'approve', reviewer).expect(200);
    expect((await history(id, owner)).items[0]).toMatchObject({
      status: 'cancelled',
      cancelReason: 'سجلت مرتين',
    });
    await conflict(ask(owner, cancel), 'aid');
    await record(id, other); // no warning any more
  });

  it('checks a requested date for similar aid and shows it to the reviewer', async () => {
    const id = await person();
    await record(id, other, { aidDate: daysAgo(20) });
    const mine = await record(id, owner);
    await lock(mine);
    const closer = correction({ aidDate: daysAgo(10) });
    const change = {
      type: 'aid_correct',
      aidId: mine,
      changes: closer,
      reason: 'التاريخ خطأ',
    };
    const warned = await ask(owner, change).expect(409);
    expect(warned.body.code).toBe('DUPLICATE_AID');
    const { id: request } = (
      await ask(owner, {
        ...change,
        changes: { ...closer, reason: 'أسرة كبيرة' },
      }).expect(201)
    ).body;
    const { body } = await get(`/indigent-requests/${request}`, reviewer);
    expect(body.fields.sort()).toEqual(['aidDate', 'duplicateOverrideReason']);
    expect(body.similar).toMatchObject([{ aidDate: daysAgo(20) }]);
    const own = await get(`/indigent-requests/${request}`, owner);
    expect(own.body.similar).toEqual([]);
    await decide(request, 'approve', reviewer).expect(200);
    expect((await history(id, owner)).items[0]).toMatchObject({
      aidDate: daysAgo(10),
      duplicateOverrideReason: 'أسرة كبيرة',
    });
  });

  it('shows requests about private aid only to reviewers who may see it', async () => {
    const mine = await record(await person(), owner, { visibility: 'private' });
    await lock(mine);
    const pending = async (cookie: string) =>
      (await get('/indigent-requests?type=aid_correct', cookie).expect(200))
        .body.counts.pending as number;
    const [some, all] = [await pending(reviewer), await pending(fullReviewer)];
    const { id: request } = (
      await ask(owner, {
        type: 'aid_correct',
        aidId: mine,
        changes: correction({ visibility: 'public' }),
        reason: 'x',
      }).expect(201)
    ).body;
    expect(await pending(reviewer)).toBe(some);
    expect(await pending(fullReviewer)).toBe(all + 1);
    await get(`/indigent-requests/${request}`, reviewer).expect(404);
    await decide(request, 'approve', reviewer).expect(404);
    await decide(request, 'approve', fullReviewer).expect(200);
    await get(`/indigent-requests/${request}`, reviewer).expect(200);
  });

  it('refuses bad data, unknown people, off categories and platform users', async () => {
    const id = await person();
    const bad = await post(
      '/aid',
      owner,
      aid([id, id], { value: 0, aidDate: daysAgo(-3), visibility: 'x' }),
    ).expect(400);
    expect(bad.body.details.map((d: { path: string }) => d.path)).toEqual([
      'value',
      'aidDate',
      'visibility',
      'people',
    ]);
    await post('/aid', owner, aid([])).expect(400);
    // The database keeps two decimals, so a third would be rounded unseen
    await post('/aid', owner, aid([id], { value: 10.005 })).expect(400);
    await post('/aid', owner, aid([id, randomUUID()])).expect(404);
    await post('/aid', admin, aid([id])).expect(403);
    await get('/aid', viewer).expect(403);
    await get(`/indigents/${randomUUID()}/aid`, owner).expect(404);

    const name = `فئة ${randomUUID()}`;
    const off = await t.prisma.aidCategory.create({
      data: { nameAr: name, nameKey: name, unitType: 'money', isActive: false },
    });
    const refused = await post(
      '/aid',
      owner,
      aid([id], { categoryId: off.id }),
    );
    expect(refused.status).toBe(409);
    expect(refused.body.details).toEqual({ field: 'aidCategory' });
  });

  it('saves only one of several identical records sent at the same moment', async () => {
    const [first, second] = [await person(), await person()];
    const answers = await Promise.all(
      // The same people in either order must not block each other
      [
        [first, second],
        [second, first],
        [first, second],
        [second, first],
      ].map((people, i) => post('/aid', i % 2 ? owner : other, aid(people))),
    );
    expect(answers.map((res) => res.status).sort()).toEqual([
      201, 409, 409, 409,
    ]);
    const saved = await t.prisma.aid.count({
      where: { indigentId: { in: [first, second] } },
    });
    expect(saved).toBe(2);
  });
});
