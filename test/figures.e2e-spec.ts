import { randomInt } from 'node:crypto';
import { today } from '../src/common/fields.js';
import type {
  AidCategory,
  Charity,
  Prisma,
} from '../src/generated/prisma/client.js';
import type { AdminPermissionKey } from '../src/generated/prisma/enums.js';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
  startingChoices,
} from './helpers.js';

describe('Charity report and dashboards (e2e)', () => {
  let t: TestApp;
  let charity: Charity;
  let own: string;
  let ownerId: string;
  let people: string[];
  let money: AidCategory;
  let food: AidCategory;
  let districtId: string;

  const get = async (path: string, cookie: string, status = 200) =>
    (await t.http().get(`/api/${path}`).set('Cookie', cookie).expect(status))
      .body;
  const signIn = async (...grants: AdminPermissionKey[]) =>
    login(t, (await createUser(t.prisma, { role: 'admin', grants })).username);
  const aid = (
    day: string,
    over: Partial<Prisma.AidCreateManyInput> = {},
  ): Prisma.AidCreateManyInput => ({
    indigentId: people[0],
    charityId: charity.id,
    categoryId: food.id,
    quantity: 1,
    aidDate: new Date(day),
    recordedById: ownerId,
    ...over,
  });

  beforeAll(async () => {
    t = await createTestApp();
    charity = await createCharity(t.prisma);
    const owner = await createUser(t.prisma, {
      role: 'charity_owner',
      charityId: charity.id,
    });
    ownerId = owner.id;
    own = await login(t, owner.username);
    money = await t.prisma.aidCategory.findFirstOrThrow({
      where: { unitType: 'money' },
    });
    food = await t.prisma.aidCategory.findFirstOrThrow({
      where: { unitType: 'quantity' },
    });
    ({ districtId } = await startingChoices(t.prisma));
    const created = await t.prisma.indigent.createManyAndReturn({
      data: ['سعاد', 'هدى'].map((name) => ({
        nationalId: String(randomInt(1e13, 9e13)),
        fullName: name,
        searchName: name,
        birthDate: new Date('1970-05-05'),
        gender: 'female' as const,
        districtId,
      })),
    });
    people = created.map((one) => one.id);
    const other = await createCharity(t.prisma);
    const cash = { categoryId: money.id, quantity: null };
    await t.prisma.aid.createMany({
      data: [
        aid('2025-01-31', { ...cash, amount: 100.1 }),
        aid('2025-01-01', { ...cash, amount: 200.2, visibility: 'private' }),
        aid('2025-03-01', { indigentId: people[1] }),
        aid('2025-03-02', { duplicateOverrideReason: 'حالة طارئة' }),
        aid('2025-03-03', { status: 'cancelled' }),
        aid('2025-03-04', { charityId: other.id }),
      ],
    });
  });
  afterAll(async () => {
    await t.app.close();
  });

  it("adds up the charity's own aid by category and month", async () => {
    const report = await get('reports/charity', own);
    expect(report).toMatchObject({
      times: 4,
      money: 300.3,
      people: 2,
      overridden: 1,
      months: [
        { month: '2025-01', times: 2, money: 300.3 },
        { month: '2025-02', times: 0, money: 0 },
        { month: '2025-03', times: 2, money: 0 },
      ],
    });
    expect(report.categories).toHaveLength(2);
    expect(report.categories).toContainEqual({
      id: money.id,
      nameAr: money.nameAr,
      nameEn: money.nameEn,
      times: 2,
      money: 300.3,
    });
  });

  it('filters the report by period and category', async () => {
    expect(
      await get('reports/charity?from=2025-01-31&to=2025-03-01', own),
    ).toMatchObject({ times: 2, people: 2, money: 100.1, overridden: 0 });
    expect(
      await get(`reports/charity?categoryId=${money.id}`, own),
    ).toMatchObject({ times: 2, people: 1 });
    expect(await get('reports/charity?to=2024-12-31', own)).toEqual({
      times: 0,
      money: 0,
      people: 0,
      overridden: 0,
      categories: [],
      months: [],
    });
    await get('reports/charity?from=soon', own, 400);
  });

  it('shows a charity its figures, latest aid and open requests', async () => {
    await t.prisma.aid.create({
      data: aid(today(), { createdAt: new Date(Date.now() + 1000) }),
    });
    const request = (over: object) => ({
      type: 'edit' as const,
      indigentId: people[0],
      charityId: charity.id,
      submittedById: ownerId,
      payload: { before: {}, after: { address: 'x' } },
      ...over,
    });
    await t.prisma.indigentRequest.createMany({
      data: [
        request({ status: 'pending' }),
        request({
          status: 'changes_requested',
          reviewNote: 'أين العنوان؟',
          reviewedAt: new Date(),
        }),
        request({ status: 'approved', reviewedAt: new Date('2025-01-01') }),
      ],
    });
    const body = await get('dashboard/charity', own);
    expect(body).toMatchObject({
      people: 2,
      aidThisMonth: 1,
      requests: { pending: 1, toComplete: 1 },
    });
    expect(body.latestAid).toHaveLength(5);
    expect(body.latestAid[0]).toMatchObject({
      indigent: { id: people[0], fullName: 'سعاد' },
      amount: null,
      recordedBy: 'Test user',
    });
  });

  it('counts for an admin only what they may know of', async () => {
    const [all, plain] = [
      await signIn('indigents_review', 'abuse_moderate', 'reports_view_all'),
      await signIn(),
    ];
    const before = await get('dashboard/platform', plain);
    const full = await get('dashboard/platform', all);
    expect(before.requests).toBeNull();
    expect(before.reports).toBeNull();

    const override = { duplicateOverrideReason: 'سبب' };
    await t.prisma.aid.createMany({
      data: [
        aid(today(), override),
        aid(today(), { ...override, visibility: 'private' }),
      ],
    });
    await t.prisma.abuseReport.create({
      data: {
        indigentId: people[0],
        charityId: charity.id,
        submittedById: ownerId,
        type: 'other',
        description: 'تفاصيل',
      },
    });
    const [after, fullAfter] = [
      await get('dashboard/platform', plain),
      await get('dashboard/platform', all),
    ];
    // Private aid adds nothing for who may not see it (BR-3)
    expect(after.aidThisMonth - before.aidThisMonth).toBe(1);
    expect(after.overridden - before.overridden).toBe(1);
    expect(fullAfter.aidThisMonth - full.aidThisMonth).toBe(2);
    expect(fullAfter.overridden - full.overridden).toBe(2);
    expect(fullAfter.reports.count - (full.reports.count as number)).toBe(1);
    expect(fullAfter.requests).toContainEqual({
      type: 'edit',
      count: expect.any(Number),
      oldest: expect.any(String),
    });
    expect(after.overriddenArea).toHaveProperty('nameAr');
  });

  it('adds up what all charities gave, by charity and area', async () => {
    const admin = await signIn('reports_view_all');
    // Only this test's aid is on these days
    const day = '2019-05-05';
    const second = await createCharity(t.prisma);
    const homeless = await t.prisma.indigent.create({
      data: {
        nationalId: String(randomInt(1e13, 9e13)),
        fullName: 'علي',
        searchName: 'علي',
        birthDate: new Date('1970-05-05'),
        gender: 'male',
      },
    });
    const cash = { categoryId: money.id, quantity: null };
    await t.prisma.aid.deleteMany({ where: { aidDate: new Date(day) } });
    await t.prisma.aid.createMany({
      data: [
        aid(day, { ...cash, amount: 0.1, visibility: 'private' }),
        aid(day, { ...cash, amount: 0.2, indigentId: people[1] }),
        aid(day, { charityId: second.id, indigentId: homeless.id }),
        aid(day, { status: 'cancelled' }),
      ],
    });
    const path = `reports/platform?from=${day}&to=${day}`;
    expect(await get(path, admin)).toMatchObject({
      times: 3,
      people: 3,
      money: 0.3,
      months: [{ month: '2019-05', times: 3 }],
      charities: [
        { id: charity.id, times: 2, money: 0.3 },
        { id: second.id, times: 1, money: 0 },
      ],
      areas: [
        { id: districtId, people: 2, times: 2, money: 0.3 },
        { id: null, people: 1, times: 1, money: 0 },
      ],
    });
    expect(await get(`${path}&charityId=${second.id}`, admin)).toMatchObject({
      times: 1,
      charities: [{ id: second.id }],
    });
    expect(await get(`${path}&districtId=${districtId}`, admin)).toMatchObject({
      times: 2,
      areas: [{ id: districtId }],
    });
    expect(await get('reports/platform/charities', admin)).toContainEqual({
      id: second.id,
      nameAr: second.nameAr,
      nameEn: null,
    });
  });

  it('keeps each side out of the other', async () => {
    const admin = await signIn('reports_view_all');
    await get('dashboard/platform', own, 403);
    await get('dashboard/charity', admin, 403);
    await get('reports/charity', admin, 403);
    for (const cookie of [own, await signIn('indigents_review')]) {
      await get('reports/platform', cookie, 403);
      await get('reports/platform/charities', cookie, 403);
    }
  });
});
