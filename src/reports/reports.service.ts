import { Injectable } from '@nestjs/common';
import { ROW, toDay, toItem } from '../aid/aid.service.js';
import { type Actor, can } from '../auth/actor.js';
import { AppError } from '../common/errors/app-error.js';
import { today } from '../common/fields.js';
import { PAGE_SIZE, paging } from '../common/paging.js';
import { dateRange, type Period } from '../common/period.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type {
  CharitySummaryQuery,
  DuplicatesQuery,
  PeopleQuery,
  PlatformQuery,
  PlatformSummaryQuery,
  RecordsQuery,
  ReportQuery,
} from './reports.schemas.js';

const NAMED = { id: true, nameAr: true, nameEn: true } as const;

/** The most rows a printed table gets */
const WHOLE = 2000;
/** How many months the chart shows at least, so that a short period has something beside it */
const CHART_MONTHS = 12;

/** Everything about the aid to count but its dates */
type Scope = Omit<Prisma.AidWhereInput, 'aidDate'>;

/**
 * The charity's and the platform's aid reports (FR-G2, FR-G3a). Cancelled aid
 * never counts (BR-6). The platform's include private aid, so they are only for
 * who holds reports.view_all.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  charitySummary(actor: Actor, query: CharitySummaryQuery) {
    return this.summary(ownScope(actor, query), query);
  }

  /** Each person the charity helped. */
  async charityPeople(actor: Actor, query: PeopleQuery) {
    const where = { ...ownScope(actor, query), aidDate: dateRange(query) };
    const { skip, take } = rowsOf(query);
    // Ordered and cut by the database: a charity can have helped very many
    const [total, rows] = await Promise.all([
      this.prisma.indigent.count({ where: { aid: { some: where } } }),
      this.prisma.$queryRaw<PersonTotals[]>`
        SELECT a.indigent_id AS id,
          count(*)::int AS times,
          coalesce(sum(a.amount), 0) AS money,
          max(a.aid_date) AS "lastAid"
        FROM aid a
        WHERE a.charity_id = ${where.charityId}::uuid AND ${countedAid(query)}
        GROUP BY a.indigent_id
        ORDER BY ${PEOPLE_ORDER[query.sort]}, id
        LIMIT ${take} OFFSET ${skip}`,
    ]);
    const people = await this.prisma.indigent.findMany({
      where: { id: { in: rows.map((row) => row.id) } },
      select: { id: true, fullName: true, district: { select: NAMED } },
    });
    const byId = new Map(people.map((one) => [one.id, one]));
    return {
      total,
      pageSize: PAGE_SIZE,
      items: rows.map((row) => ({
        ...row,
        money: Number(row.money),
        lastAid: toDay(row.lastAid),
        ...byId.get(row.id)!,
      })),
    };
  }

  /** The records behind the charity's totals. */
  async charityRecords(actor: Actor, query: RecordsQuery) {
    const where = { ...ownScope(actor, query), aidDate: dateRange(query) };
    const order = query.sort.startsWith('-') ? 'desc' : 'asc';
    const [total, rows] = await Promise.all([
      this.prisma.aid.count({ where }),
      this.prisma.aid.findMany({
        where,
        orderBy: [
          ...(query.sort.endsWith('amount')
            ? [{ amount: { sort: order, nulls: 'last' } as const }]
            : []),
          { aidDate: query.sort.endsWith('aidDate') ? order : 'desc' },
          { createdAt: 'desc' },
          { id: 'asc' },
        ],
        ...rowsOf(query),
        select: {
          ...ROW,
          indigent: { select: { id: true, fullName: true } },
        },
      }),
    ]);
    return { total, pageSize: PAGE_SIZE, items: rows.map(toItem) };
  }

  platformSummary(actor: Actor, query: PlatformSummaryQuery) {
    return this.summary(platformScope(actor, query), query);
  }

  /**
   * What each charity gave, those that gave nothing too. Sent whole: there are
   * as many rows as charities in the city.
   */
  async byCharity(actor: Actor, query: PlatformQuery) {
    const where = { ...platformScope(actor, query), aidDate: dateRange(query) };
    const [groups, overridden, charities] = await Promise.all([
      this.prisma.aid.groupBy({
        by: ['charityId', 'indigentId'],
        where,
        _count: true,
        _sum: { amount: true },
      }),
      this.prisma.aid.groupBy({
        by: ['charityId'],
        where: { ...where, duplicateOverrideReason: { not: null } },
        _count: true,
      }),
      this.prisma.charity.findMany({
        where: {
          id: query.charityId,
          OR: [{ status: 'active' }, { aid: { some: where } }],
        },
        select: NAMED,
      }),
    ]);
    const rows = groupBy(groups, (group) => group.charityId);
    const warned = new Map(
      overridden.map((one) => [one.charityId, one._count]),
    );
    return charities
      .map((charity) => ({
        ...charity,
        ...addUp(rows.get(charity.id) ?? []),
        overridden: warned.get(charity.id) ?? 0,
      }))
      .sort(mostFirst);
  }

  /** People on the list against people helped, by where they live. Sent whole, like the managed list of areas. */
  async byArea(actor: Actor, query: PlatformQuery) {
    assertMaySeeAll(actor);
    const { charityId, districtId: area } = query;
    const [helped, listed, districts] = await Promise.all([
      this.prisma.$queryRaw<AreaTotals[]>`
        SELECT p.district_id AS "districtId",
          count(*)::int AS people,
          sum(given.times)::int AS times,
          coalesce(sum(given.money), 0) AS money
        FROM (
          SELECT a.indigent_id, count(*) AS times, sum(a.amount) AS money
          FROM aid a
          WHERE ${countedAid(query)}
            ${charityId ? Prisma.sql`AND a.charity_id = ${charityId}::uuid` : Prisma.empty}
          GROUP BY a.indigent_id
        ) given
        JOIN indigents p ON p.id = given.indigent_id
        ${area ? Prisma.sql`WHERE p.district_id = ${area}::uuid` : Prisma.empty}
        GROUP BY p.district_id`,
      this.prisma.indigent.groupBy({
        by: ['districtId'],
        where: { districtId: query.districtId },
        _count: true,
      }),
      this.prisma.district.findMany({ select: NAMED }),
    ]);
    const inArea = new Map(
      helped.map(({ districtId, money, ...row }) => [
        districtId,
        { ...row, money: Number(money) },
      ]),
    );
    const byId = new Map(districts.map((one) => [one.id, one]));
    return listed
      .map(({ districtId, _count }) => ({
        // No id: people whose area is not known
        ...(byId.get(districtId ?? '') ?? {
          id: null,
          nameAr: '',
          nameEn: null,
        }),
        listed: _count,
        ...(inArea.get(districtId) ?? { people: 0, times: 0, money: 0 }),
      }))
      .sort(mostFirst);
  }

  /**
   * People who received the same kind of aid from more than one charity within
   * the days its category warns about. Looks around the edges of the period and
   * past the charity filter for the other side, and shows both.
   */
  async duplicates(actor: Actor, query: DuplicatesQuery) {
    assertMaySeeAll(actor);
    const { from, to, categoryId, charityId, districtId } = query;
    const only = Prisma.join(
      [
        Prisma.sql`a.status = 'active' AND b.status = 'active'`,
        ...(from ? [Prisma.sql`a.aid_date >= ${from}::date`] : []),
        ...(to ? [Prisma.sql`a.aid_date <= ${to}::date`] : []),
        ...(categoryId
          ? [Prisma.sql`a.category_id = ${categoryId}::uuid`]
          : []),
        ...(charityId ? [Prisma.sql`a.charity_id = ${charityId}::uuid`] : []),
        ...(districtId
          ? [Prisma.sql`p.district_id = ${districtId}::uuid`]
          : []),
      ],
      ' AND ',
    );
    const found = await this.prisma.$queryRaw<
      {
        id: string;
        indigentId: string;
        times: number;
        charities: number;
        money: Prisma.Decimal | null;
        lastAid: Date;
        explained: boolean;
        aid: string[];
      }[]
    >`
      WITH pairs AS (
        SELECT a.id AS one, b.id AS other
        FROM aid a
        JOIN aid_categories c ON c.id = a.category_id
        JOIN indigents p ON p.id = a.indigent_id
        JOIN aid b ON b.indigent_id = a.indigent_id
          AND b.category_id = a.category_id
          AND b.charity_id <> a.charity_id
          AND b.aid_date BETWEEN a.aid_date - c.duplicate_window_days
            AND a.aid_date + c.duplicate_window_days
        WHERE ${only}
      ), involved AS (
        SELECT one AS id FROM pairs UNION SELECT other FROM pairs
      )
      SELECT x.indigent_id || ':' || x.category_id AS id,
        x.indigent_id AS "indigentId",
        count(*)::int AS times,
        count(DISTINCT x.charity_id)::int AS charities,
        sum(x.amount) AS money,
        max(x.aid_date) AS "lastAid",
        bool_or(x.duplicate_override_reason IS NOT NULL) AS explained,
        array_agg(x.id::text) AS aid
      FROM involved JOIN aid x ON x.id = involved.id
      GROUP BY x.indigent_id, x.category_id`;
    const rows = found.map((row) => ({
      ...row,
      money: Number(row.money ?? 0),
      lastAid: toDay(row.lastAid),
    }));
    const { items, ...page } = cut(rows, query);
    const aid = await this.prisma.aid.findMany({
      where: { id: { in: items.flatMap((row) => row.aid) } },
      orderBy: [{ aidDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: {
        ...ROW,
        indigentId: true,
        indigent: {
          select: { id: true, fullName: true, district: { select: NAMED } },
        },
      },
    });
    const byCase = groupBy(
      aid,
      (one) => `${one.indigentId}:${one.category.id}`,
    );
    return {
      ...page,
      /** Of all pages */
      people: new Set(rows.map((row) => row.indigentId)).size,
      money: sum(rows, 'money'),
      unexplained: rows.filter((row) => !row.explained).length,
      items: items.map(({ id, times, charities, money, lastAid }) => {
        const given = byCase.get(id)!;
        return {
          id,
          times,
          charities,
          money,
          lastAid,
          person: given[0].indigent,
          category: given[0].category,
          aid: given.map(toItem),
        };
      }),
    };
  }

  /** Every charity by name, for the report's filter. */
  charityNames() {
    return this.prisma.charity.findMany({
      orderBy: [{ nameAr: 'asc' }, { id: 'asc' }],
      select: NAMED,
    });
  }

  private async summary(
    scope: Scope,
    query: Period & { compareFrom?: string; compareTo?: string },
  ) {
    const where = { ...scope, aidDate: dateRange(query) };
    const { compareFrom, compareTo } = query;
    const [figures, before, groups, months] = await Promise.all([
      this.figures(where),
      compareFrom && compareTo
        ? this.figures({
            ...scope,
            aidDate: dateRange({ from: compareFrom, to: compareTo }),
          })
        : null,
      this.prisma.aid.groupBy({
        by: ['categoryId'],
        where,
        _count: true,
        _sum: { amount: true },
      }),
      this.months(scope, query),
    ]);
    const names = await this.prisma.aidCategory.findMany({
      where: { id: { in: groups.map((group) => group.categoryId) } },
      select: { ...NAMED, unitType: true },
    });
    const byId = new Map(names.map((one) => [one.id, one]));
    return {
      figures,
      /** The same for the period to compare with */
      before,
      categories: groups
        .map((group) => ({
          ...byId.get(group.categoryId)!,
          ...totalsOf(group),
        }))
        .sort(mostFirst),
      months,
    };
  }

  private async figures(where: Prisma.AidWhereInput) {
    const [totals, people, overridden] = await Promise.all([
      this.prisma.aid.aggregate({
        where,
        _count: true,
        _sum: { amount: true },
      }),
      this.prisma.indigent.count({ where: { aid: { some: where } } }),
      this.prisma.aid.count({
        where: { ...where, duplicateOverrideReason: { not: null } },
      }),
    ]);
    return {
      ...totalsOf(totals),
      people,
      /** Given despite a warning that the person recently received the same */
      overridden,
    };
  }

  /**
   * Whole months for the chart, the empty ones too: those of the period, and
   * earlier ones when it has fewer than twelve.
   */
  private async months(scope: Scope, { from, to }: Period) {
    const end = to && to < today() ? to : today();
    const year = monthsBefore(end, CHART_MONTHS - 1);
    const start = from && (from < year ? `${from.slice(0, 7)}-01` : year);
    const last = new Date(`${monthsBefore(end, -1)}T00:00:00Z`);
    const days = await this.prisma.aid.groupBy({
      by: ['aidDate'],
      where: {
        ...scope,
        aidDate: { gte: start && new Date(`${start}T00:00:00Z`), lt: last },
      },
      orderBy: { aidDate: 'asc' },
      _count: true,
      _sum: { amount: true },
    });
    const byMonth = groupBy(days, (day) => toDay(day.aidDate).slice(0, 7));
    const first = days.length ? toDay(days[0].aidDate) : year;
    const months = [];
    for (
      let month = monthsBefore(first < year ? first : year, 0);
      month < toDay(last);
      month = monthsBefore(month, -1)
    ) {
      const key = month.slice(0, 7);
      const { times, money } = addUp(byMonth.get(key) ?? []);
      months.push({ month: key, times, money });
    }
    return months;
  }
}

function ownScope(
  { charityId }: Actor,
  { categoryId }: { categoryId?: string },
) {
  if (!charityId) throw AppError.forbidden();
  return { charityId, categoryId, status: 'active' } satisfies Scope;
}

function platformScope(
  actor: Actor,
  { categoryId, charityId, districtId }: PlatformQuery,
) {
  assertMaySeeAll(actor);
  return {
    status: 'active',
    categoryId,
    charityId,
    indigent: districtId ? { districtId } : undefined,
  } satisfies Scope;
}

/** The aid of a report, as `a` in a query of its own: not cancelled, by date and category. */
const countedAid = ({ from, to, categoryId }: ReportQuery) =>
  Prisma.join(
    [
      Prisma.sql`a.status = 'active'`,
      ...(from ? [Prisma.sql`a.aid_date >= ${from}::date`] : []),
      ...(to ? [Prisma.sql`a.aid_date <= ${to}::date`] : []),
      ...(categoryId ? [Prisma.sql`a.category_id = ${categoryId}::uuid`] : []),
    ],
    ' AND ',
  );

interface PersonTotals {
  id: string;
  times: number;
  money: Prisma.Decimal;
  lastAid: Date;
}
const PEOPLE_ORDER: Record<PeopleQuery['sort'], Prisma.Sql> = {
  times: Prisma.sql`times`,
  '-times': Prisma.sql`times DESC`,
  money: Prisma.sql`money`,
  '-money': Prisma.sql`money DESC`,
  lastAid: Prisma.sql`"lastAid"`,
  '-lastAid': Prisma.sql`"lastAid" DESC`,
};

interface AreaTotals {
  districtId: string | null;
  people: number;
  times: number;
  money: Prisma.Decimal;
}

/** These figures count private aid (BR-3). */
function assertMaySeeAll(actor: Actor) {
  if (!can(actor, 'reports.view_all')) throw AppError.forbidden();
}

/** The first day of the month so many months before a day's. */
function monthsBefore(day: string, months: number) {
  const [year, month] = day.split('-').map(Number);
  return toDay(new Date(Date.UTC(year, month - 1 - months, 1)));
}

const rowsOf = ({ page, whole }: { page: number; whole?: string }) =>
  whole ? { skip: 0, take: WHOLE } : paging(page, PAGE_SIZE);

/** Orders rows by a column, and takes one page of them or, to print, all. */
function cut<T extends { id: string }>(
  rows: T[],
  { sort, page, whole }: { sort: string; page: number; whole?: string },
) {
  const key = sort.replace('-', '') as keyof T;
  const turn = sort.startsWith('-') ? -1 : 1;
  const sorted = rows.sort((a, b) => {
    if (a[key] !== b[key]) return a[key] > b[key] ? turn : -turn;
    return a.id < b.id ? -1 : 1;
  });
  const { skip, take } = rowsOf({ page, whole });
  return {
    total: rows.length,
    pageSize: PAGE_SIZE,
    items: sorted.slice(skip, skip + take),
  };
}

interface Totals {
  times: number;
  money: number;
}
interface Group {
  _count: number;
  _sum: { amount: Prisma.Decimal | null };
}

const totalsOf = (group: Group): Totals => ({
  times: group._count,
  money: group._sum.amount?.toNumber() ?? 0,
});

/** Totals of groups that stand for one person each, or of days. */
function addUp(groups: Group[]) {
  const rows = groups.map(totalsOf);
  return {
    people: rows.length,
    times: rows.reduce((total, row) => total + row.times, 0),
    money: sum(rows, 'money'),
  };
}

/** Adds money in whole piastres, so that decimals do not drift. */
const sum = <K extends string>(rows: Record<K, number>[], key: K) =>
  rows.reduce((total, row) => total + Math.round(row[key] * 100), 0) / 100;

function groupBy<T, K>(rows: T[], keyOf: (row: T) => K) {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

const mostFirst = (
  a: Totals & { nameAr: string },
  b: Totals & { nameAr: string },
) => b.times - a.times || a.nameAr.localeCompare(b.nameAr);
