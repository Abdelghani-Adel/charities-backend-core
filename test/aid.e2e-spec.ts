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
});
