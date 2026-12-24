import { randomInt } from 'node:crypto';
import { today } from '../src/common/fields.js';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
} from './helpers.js';

describe('Fundraising cases (e2e)', () => {
  let t: TestApp;
  let owner: string;
  let employee: string;
  let other: string;
  let otherOwner: string;
  let admin: string;
  let charityId: string;
  let indigentId: string;

  beforeAll(async () => {
    t = await createTestApp();
    const signIn = async (opts: Parameters<typeof createUser>[1]) =>
      login(t, (await createUser(t.prisma, opts)).username);
    charityId = (await createCharity(t.prisma)).id;
    const theirs = (await createCharity(t.prisma)).id;
    owner = await signIn({ role: 'charity_owner', charityId });
    employee = await signIn({ role: 'charity_employee', charityId });
    other = await signIn({ role: 'charity_employee', charityId: theirs });
    otherOwner = await signIn({ role: 'charity_owner', charityId: theirs });
    admin = await signIn({ role: 'admin', grants: ['audit_view'] });
  });
  beforeEach(async () => {
    indigentId = (
      await t.prisma.indigent.create({
        data: {
          nationalId: String(randomInt(1e13, 9e13)),
          fullName: 'محمد عبد الله',
          searchName: 'محمد عبد الله',
          birthDate: new Date('1985-03-12'),
          gender: 'male',
        },
      })
    ).id;
  });
  afterAll(async () => {
    await t.app.close();
  });

  const get = async (path: string, cookie: string, status = 200) =>
    (await t.http().get(`/api${path}`).set('Cookie', cookie).expect(status))
      .body;
  const send = async (
    method: 'post' | 'put',
    path: string,
    cookie: string,
    body: object,
    status: number,
  ) =>
    (
      await t
        .http()
        [method](`/api/fundraising${path}`)
        .set('Cookie', cookie)
        .send(body)
        .expect(status)
    ).body;
  const details = {
    title: 'عملية قسطرة قلب',
    caseType: 'medical',
    targetAmount: 1000,
    deadline: null as string | null,
    description: 'حسب تقرير المستشفى',
  };
  const open = async (over: object = {}): Promise<string> =>
    (await send('post', '', owner, { ...details, indigentId, ...over }, 201))
      .id;
  const give = (
    id: string,
    cookie: string,
    amount: number,
    over: object = {},
    status = 201,
  ) =>
    send(
      'post',
      `/${id}/contributions`,
      cookie,
      { source: 'charity', amount, contributionDate: today(), ...over },
      status,
    );
  const one = (id: string, cookie = other) => get(`/fundraising/${id}`, cookie);

  it('is opened by an owner only, and seen by everyone', async () => {
    const body = { ...details, indigentId };
    for (const cookie of [employee, admin])
      await send('post', '', cookie, body, 403);
    await send('post', '', owner, { ...body, targetAmount: 0 }, 400);
    await send('post', '', owner, { ...body, targetAmount: 999.995 }, 400);
    await send('post', '', owner, { ...body, deadline: '2026-01-01' }, 400);
    const id = await open({ deadline: today() });
    for (const cookie of [owner, other, admin])
      expect(await one(id, cookie)).toMatchObject({
        ...details,
        deadline: today(),
        status: 'open',
        raised: 0,
        charity: { id: charityId },
        indigent: { id: indigentId },
      });
  });

  it('adds up what anyone gave and becomes funded at the target', async () => {
    const id = await open();
    await give(id, other, 400.1);
    await give(id, employee, 299.95, {
      source: 'donor',
      sourceName: 'الحاج سمير',
    });
    await give(id, admin, 100, {}, 403); // an admin has no charity to give from
    await give(id, admin, 299.94, { source: 'donor' });
    expect(await one(id)).toMatchObject({ status: 'open', raised: 999.99 });
    await give(id, other, 0.01, { notes: 'تحويل للمستشفى' });
    expect(await one(id)).toMatchObject({ status: 'funded', raised: 1000 });
    await give(id, other, 50);
    expect(await one(id)).toMatchObject({ status: 'funded', raised: 1050 });

    const seen = await get(`/fundraising/${id}/contributions`, other);
    expect(seen).toMatchObject({ total: 5, pageSize: 25 });
    expect(seen.items[4]).toMatchObject({
      own: true,
      amount: 400.1,
      recordedBy: 'Test user',
    });
    // Another charity's employee is not named, nor is an admin
    expect(seen.items[3]).toMatchObject({
      own: false,
      charity: null,
      sourceName: 'الحاج سمير',
      recordedBy: null,
      recordedByCharity: { id: charityId },
    });
    expect(seen.items[2]).toMatchObject({
      own: false,
      recordedBy: null,
      recordedByCharity: null,
    });
  });

  it('counts contributions made at the same time', async () => {
    const id = await open();
    await Promise.all([give(id, other, 500), give(id, employee, 500)]);
    expect(await one(id)).toMatchObject({ status: 'funded', raised: 1000 });
  });

  it('cancels a contribution made by mistake, by the side that recorded it', async () => {
    const id = await open();
    const { id: mistake } = await give(id, other, 1000);
    const cancel = (cookie: string, status: number, reason = 'رقم خطأ') =>
      send(
        'post',
        `/${id}/contributions/${mistake}/cancel`,
        cookie,
        { reason },
        status,
      );
    await cancel(owner, 403);
    await cancel(admin, 403);
    await cancel(other, 400, ' ');
    await cancel(otherOwner, 204);
    expect((await cancel(other, 409)).details).toEqual({
      field: 'contribution',
    });
    expect(await one(id)).toMatchObject({ status: 'open', raised: 0 });
    const reasonFor = async (cookie: string) =>
      (await get(`/fundraising/${id}/contributions`, cookie)).items[0];
    expect(await reasonFor(other)).toMatchObject({ cancelReason: 'رقم خطأ' });
    expect(await reasonFor(owner)).toMatchObject({
      cancelReason: null,
      cancelledAt: expect.any(String),
    });
  });

  it('is changed by its own owner, and the status follows the target', async () => {
    const id = await open();
    await give(id, other, 600);
    const changed = { ...details, targetAmount: 600 };
    await send('put', `/${id}`, otherOwner, changed, 403);
    await send('put', `/${id}`, employee, changed, 403);
    await send('put', `/${id}`, owner, changed, 204);
    expect(await one(id)).toMatchObject({
      status: 'funded',
      targetAmount: 600,
    });
    await send('put', `/${id}`, owner, details, 204);
    expect(await one(id)).toMatchObject({ status: 'open' });
    // A deadline that passed may stay, but not be set
    await t.prisma.fundraisingCase.update({
      where: { id },
      data: { deadline: new Date('2026-01-01') },
    });
    const late = { ...details, title: 'عنوان', deadline: '2026-01-01' };
    await send('put', `/${id}`, owner, late, 204);
    await send(
      'put',
      `/${id}`,
      owner,
      { ...late, deadline: '2026-01-02' },
      400,
    );
  });

  it('ends once, with a note, and takes nothing more', async () => {
    const id = await open();
    const { id: given } = await give(id, other, 10);
    const end = (cookie: string, status: number, over: object = {}) =>
      send(
        'post',
        `/${id}/close`,
        cookie,
        { outcome: 'closed', note: 'تمت العملية', ...over },
        status,
      );
    await end(employee, 403);
    await end(otherOwner, 403);
    await end(owner, 400, { note: '' });
    await end(owner, 204);
    expect(await one(id)).toMatchObject({
      status: 'closed',
      outcomeNote: 'تمت العملية',
      raised: 10,
    });
    const refused = { field: 'fundraisingCase' };
    expect((await end(owner, 409)).details).toEqual(refused);
    expect((await give(id, other, 5, {}, 409)).details).toEqual(refused);
    await send('put', `/${id}`, owner, details, 409);
    await send(
      'post',
      `/${id}/contributions/${given}/cancel`,
      other,
      { reason: 'x' },
      409,
    );
  });

  it('lists by status, type, person and charity', async () => {
    const [first, second] = [await open(), await open({ caseType: 'debts' })];
    await send(
      'post',
      `/${first}/close`,
      owner,
      { outcome: 'cancelled', note: 'سافر' },
      204,
    );
    await give(second, other, 250);
    const list = async (query: string, cookie = other) =>
      get(`/fundraising?indigentId=${indigentId}${query}`, cookie);
    expect(await list('')).toMatchObject({
      total: 2,
      counts: { open: 1, funded: 0, closed: 0, cancelled: 1 },
      items: [{ id: second, raised: 250 }, { id: first }],
    });
    expect((await list('&status=cancelled')).items).toHaveLength(1);
    expect(await list('&type=debts')).toMatchObject({ total: 1 });
    expect((await list('&from=own')).total).toBe(0);
    expect((await list('&from=own', owner)).total).toBe(2);
    await get('/fundraising?from=own', admin, 403);

    // The printed file leaves the cancelled one out
    const { cases } = await get(`/indigents/${indigentId}/report`, other);
    expect(cases).toMatchObject([{ id: second, raised: 250 }]);
    const past = `/indigents/${indigentId}/report?to=2026-01-01`;
    expect((await get(past, other)).cases).toEqual([]);
  });

  it('counts open cases for the dashboard and leaves a trail', async () => {
    const before = (await get('/dashboard/charity', other)).openCases;
    const id = await open();
    expect((await get('/dashboard/charity', other)).openCases).toBe(before + 1);
    await give(id, other, 1000);
    const { items } = await get('/audit-log?group=fundraising', admin);
    const mine = items.filter(
      (entry: { subject: { caseId: string } }) => entry.subject?.caseId === id,
    );
    expect(mine.map((entry: { action: string }) => entry.action)).toEqual([
      'contribution.recorded',
      'fundraising_case.created',
    ]);
    expect(mine[0].changes).toContainEqual({
      field: 'status',
      before: 'open',
      after: 'funded',
    });
  });
});
