import { randomInt } from 'node:crypto';
import type { AidCategory } from '../src/generated/prisma/client.js';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
} from './helpers.js';

describe("Person's report (e2e)", () => {
  let t: TestApp;
  let person: string;
  let own: string;
  let other: string;
  let admin: string;
  let categories: AidCategory[];

  beforeAll(async () => {
    t = await createTestApp();
    const [mine, theirs] = [
      await createCharity(t.prisma),
      await createCharity(t.prisma),
    ];
    const recorder = await createUser(t.prisma, {
      role: 'charity_owner',
      charityId: mine.id,
    });
    own = await login(t, recorder.username);
    const employee = await createUser(t.prisma, {
      role: 'charity_employee',
      charityId: theirs.id,
    });
    other = await login(t, employee.username);
    admin = await login(
      t,
      (
        await createUser(t.prisma, {
          role: 'admin',
          grants: ['reports_view_all'],
        })
      ).username,
    );
    categories = await t.prisma.aidCategory.findMany({ take: 2 });
    person = (
      await t.prisma.indigent.create({
        data: {
          nationalId: String(randomInt(1e13, 9e13)),
          fullName: 'سعاد محمود',
          searchName: 'سعاد محمود',
          birthDate: new Date('1970-05-05'),
          gender: 'female',
        },
      })
    ).id;

    const aid = (day: string, over: object = {}) => ({
      indigentId: person,
      charityId: mine.id,
      categoryId: categories[0].id,
      quantity: 1,
      aidDate: new Date(day),
      recordedById: recorder.id,
      ...over,
    });
    await t.prisma.aid.createMany({
      data: [
        aid('2026-10-01'),
        aid('2026-11-01', { categoryId: categories[1].id }),
        aid('2026-12-01', { visibility: 'private' }),
        aid('2026-12-02', { status: 'cancelled' }),
      ],
    });
    const report = (over: object) => ({
      indigentId: person,
      charityId: mine.id,
      submittedById: recorder.id,
      type: 'other',
      description: 'تفاصيل',
      ...over,
    });
    await t.prisma.abuseReport.createMany({
      data: [
        report({ status: 'confirmed', incidentDate: new Date('2026-10-05') }),
        // 1 December in Egypt, still 30 November in UTC
        report({ status: 'confirmed', createdAt: '2026-11-30T22:30:00Z' }),
        report({ status: 'pending', incidentDate: new Date('2026-10-05') }),
      ],
    });
  });
  afterAll(async () => {
    await t.app.close();
  });

  const read = async (cookie: string, query = '') => {
    const { body } = await t
      .http()
      .get(`/api/indigents/${person}/report?${query}`)
      .set('Cookie', cookie)
      .expect(200);
    return {
      aid: body.aid.map((one: { aidDate: string }) => one.aidDate),
      reports: body.reports.length as number,
    };
  };

  it('holds the aid the reader may see and the confirmed reports only', async () => {
    const all = ['2026-12-01', '2026-11-01', '2026-10-01'];
    expect(await read(own)).toEqual({ aid: all, reports: 2 });
    expect(await read(admin)).toEqual({ aid: all, reports: 2 });
    // Another charity's private aid never shows (BR-3)
    expect(await read(other)).toEqual({ aid: all.slice(1), reports: 2 });
  });

  it('filters by period, both days included, and by category', async () => {
    expect(await read(own, 'from=2026-10-01&to=2026-11-01')).toEqual({
      aid: ['2026-11-01', '2026-10-01'],
      reports: 1,
    });
    expect(await read(own, 'from=2026-12-01&to=2026-12-01')).toEqual({
      aid: ['2026-12-01'],
      reports: 1,
    });
    expect((await read(own, `categoryId=${categories[1].id}`)).aid).toEqual([
      '2026-11-01',
    ]);
    await t
      .http()
      .get(`/api/indigents/${person}/report?from=soon`)
      .set('Cookie', own)
      .expect(400);
  });
});
