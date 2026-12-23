import { randomInt } from 'node:crypto';
import { today } from '../src/common/fields.js';
import type {
  AidCategory,
  Charity,
  Prisma,
} from '../src/generated/prisma/client.js';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
  startingChoices,
} from './helpers.js';

describe('Aid reports (e2e)', () => {
  let t: TestApp;
  let first: Charity;
  let second: Charity;
  let own: string;
  let admin: string;
  let ownerId: string;
  /** The first two live in an area of their own; the third has none and got nothing */
  let people: string[];
  let districtId: string;
  let money: AidCategory;
  let food: AidCategory;

  const get = async (path: string, cookie: string, status = 200) =>
    (
      await t
        .http()
        .get(`/api/reports/${path}`)
        .set('Cookie', cookie)
        .expect(status)
    ).body;
  // Only this file's aid is in these days
  const PERIOD = 'from=2018-03-01&to=2018-04-30';

  beforeAll(async () => {
    t = await createTestApp();
    first = await createCharity(t.prisma);
    second = await createCharity(t.prisma);
    const owner = await createUser(t.prisma, {
      role: 'charity_owner',
      charityId: first.id,
    });
    ownerId = owner.id;
    own = await login(t, owner.username);
    const viewer = await createUser(t.prisma, {
      role: 'admin',
      grants: ['reports_view_all'],
    });
    admin = await login(t, viewer.username);
    await startingChoices(t.prisma);
    const key = `area ${randomInt(1e9)}`;
    districtId = (
      await t.prisma.district.create({ data: { nameAr: key, nameKey: key } })
    ).id;
    const category = (unitType: 'money' | 'quantity') => {
      const name = `${unitType} ${randomInt(1e9)}`;
      return t.prisma.aidCategory.create({
        data: {
          nameAr: name,
          nameKey: name,
          unitType,
          duplicateWindowDays: 10,
        },
      });
    };
    money = await category('money');
    food = await category('quantity');
    const created = await t.prisma.indigent.createManyAndReturn({
      data: ['سعاد', 'هدى', 'علي'].map((name, i) => ({
        nationalId: String(randomInt(1e13, 9e13)),
        fullName: name,
        searchName: name,
        birthDate: new Date('1970-05-05'),
        gender: 'female' as const,
        districtId: i < 2 ? districtId : null,
      })),
    });
    people = created.map((one) => one.id);
    await t.prisma.aid.deleteMany({
      where: {
        aidDate: { gte: new Date('2017-01-01'), lt: new Date('2018-12-31') },
      },
    });
    const aid = (
      day: string,
      amount: number | null,
      over: Partial<Prisma.AidCreateManyInput> = {},
    ): Prisma.AidCreateManyInput => ({
      indigentId: people[0],
      charityId: first.id,
      categoryId: amount ? money.id : food.id,
      amount,
      quantity: amount ? null : 1,
      aidDate: new Date(day),
      recordedById: ownerId,
      ...over,
    });
    await t.prisma.aid.createMany({
      data: [
        aid('2018-02-25', 50),
        aid('2018-03-01', 100.1),
        // Given again in the ten days, by another charity, privately
        aid('2018-03-11', 200.2, {
          charityId: second.id,
          visibility: 'private',
          duplicateOverrideReason: 'حالة طارئة',
        }),
        // One day too late to repeat the last one
        aid('2018-03-22', 10),
        aid('2018-04-02', null, { indigentId: people[1] }),
        // The same charity again is not taking from two
        aid('2018-04-03', null, { indigentId: people[1] }),
        aid('2018-04-04', null, {
          indigentId: people[1],
          charityId: second.id,
          status: 'cancelled',
        }),
      ],
    });
  });
  afterAll(async () => {
    await t.app.close();
  });

  it("adds up the charity's own aid and compares it", async () => {
    const report = await get(
      `charity?${PERIOD}&compareFrom=2018-01-01&compareTo=2018-02-28`,
      own,
    );
    expect(report.figures).toEqual({
      times: 4,
      money: 110.1,
      people: 2,
      overridden: 0,
    });
    expect(report.before).toMatchObject({ times: 1, money: 50, people: 1 });
    expect(report.categories).toHaveLength(2);
    expect(report.categories).toContainEqual({
      id: money.id,
      nameAr: money.nameAr,
      nameEn: null,
      unitType: 'money',
      times: 2,
      money: 110.1,
    });
    // Whole months, and the ones before the period to make twelve
    expect(report.months).toHaveLength(12);
    expect(report.months[0].month).toBe('2017-05');
    expect(report.months.slice(-3)).toEqual([
      { month: '2018-02', times: 1, money: 50 },
      { month: '2018-03', times: 2, money: 110.1 },
      { month: '2018-04', times: 2, money: 0 },
    ]);
    const alone = await get(`charity?${PERIOD}&categoryId=${food.id}`, own);
    expect(alone).toMatchObject({ before: null, figures: { times: 2 } });
    await get('charity?from=soon', own, 400);
  });

  it('shows every month of a longer period, up to this one', async () => {
    const { months } = await get('charity?from=2018-01-01', own);
    expect(months[0].month).toBe('2018-02');
    expect(months.at(-1).month).toBe(today().slice(0, 7));
  });

  it('lists who the charity helped and the records behind it', async () => {
    const helped = await get(`charity/people?${PERIOD}&sort=-money`, own);
    expect(helped).toMatchObject({
      total: 2,
      items: [
        { id: people[0], fullName: 'سعاد', times: 2, money: 110.1 },
        { id: people[1], times: 2, money: 0, lastAid: '2018-04-03' },
      ],
    });
    const up = await get(`charity/people?${PERIOD}&sort=lastAid`, own);
    expect(up.items[0]).toMatchObject({
      id: people[0],
      lastAid: '2018-03-22',
      district: { id: districtId },
    });
    expect(
      (await get(`charity/people?${PERIOD}&page=2`, own)).items,
    ).toHaveLength(0);
    expect(
      (await get(`charity/people?${PERIOD}&page=2&whole=true`, own)).items,
    ).toHaveLength(2);
    await get('charity/people?sort=name', own, 400);

    const records = await get(`charity/records?${PERIOD}&sort=-amount`, own);
    expect(records.total).toBe(4);
    expect(records.items[0]).toMatchObject({
      amount: 100.1,
      aidDate: '2018-03-01',
      indigent: { fullName: 'سعاد' },
    });
    expect(records.items.at(-1).amount).toBeNull();
  });

  it('compares charities, those that gave nothing too', async () => {
    const idle = await createCharity(t.prisma);
    const rows = await get(`platform/charities?${PERIOD}`, admin);
    expect(rows.slice(0, 2)).toMatchObject([
      { id: first.id, times: 4, people: 2, money: 110.1, overridden: 0 },
      { id: second.id, times: 1, people: 1, money: 200.2, overridden: 1 },
    ]);
    expect(rows).toContainEqual(
      expect.objectContaining({ id: idle.id, times: 0, people: 0 }),
    );
    expect(
      await get(`platform/charities?${PERIOD}&charityId=${second.id}`, admin),
    ).toHaveLength(1);
    expect(await get('platform/charity-names', admin)).toContainEqual(
      expect.objectContaining({ id: second.id }),
    );
    expect(await get(`platform?${PERIOD}`, admin)).toMatchObject({
      figures: { times: 5, people: 2, money: 310.3, overridden: 1 },
      before: null,
    });
  });

  it('sets the people on the list against those helped, by area', async () => {
    const path = `platform/areas?${PERIOD}&categoryId=${money.id}`;
    const rows = await get(path, admin);
    expect(rows[0]).toMatchObject({
      id: districtId,
      listed: 2,
      people: 1,
      times: 3,
      money: 310.3,
    });
    expect(rows).toContainEqual(
      expect.objectContaining({ id: null, people: 0, times: 0 }),
    );
    expect(await get(`${path}&districtId=${districtId}`, admin)).toHaveLength(
      1,
    );
  });

  it('finds who got the same from several charities', async () => {
    const found = await get(`platform/duplicates?${PERIOD}`, admin);
    expect(found).toMatchObject({
      total: 1,
      people: 1,
      money: 300.3,
      unexplained: 0,
      items: [
        {
          times: 2,
          charities: 2,
          money: 300.3,
          lastAid: '2018-03-11',
          person: { id: people[0], fullName: 'سعاد' },
          category: { id: money.id },
          aid: [
            { charity: { id: first.id }, duplicateOverrideReason: null },
            {
              charity: { id: second.id },
              duplicateOverrideReason: 'حالة طارئة',
              visibility: 'private',
            },
          ],
        },
      ],
    });
    const total = async (query: string) =>
      (await get(`platform/duplicates?${query}`, admin)).total;
    // The other side may be outside the period and the charity filter
    expect(await total('from=2018-03-11&to=2018-03-12')).toBe(1);
    expect(await total(`${PERIOD}&charityId=${first.id}`)).toBe(1);
    expect(await total(`${PERIOD}&districtId=${districtId}`)).toBe(1);
    expect(await total(`${PERIOD}&categoryId=${food.id}`)).toBe(0);
    expect(await total('from=2018-03-12&to=2018-04-30')).toBe(0);
  });

  it('keeps each side out of the other', async () => {
    const reviewer = await createUser(t.prisma, {
      role: 'admin',
      grants: ['indigents_review'],
    });
    const plain = await login(t, reviewer.username);
    for (const path of [
      '',
      '/charities',
      '/areas',
      '/duplicates',
      '/charity-names',
    ])
      for (const cookie of [own, plain])
        await get(`platform${path}`, cookie, 403);
    for (const path of ['', '/people', '/records'])
      await get(`charity${path}`, admin, 403);
  });
});
