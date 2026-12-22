import { Injectable } from '@nestjs/common';
import { type Actor, can, isCharityRole } from '../auth/actor.js';
import { visibleAid, visibleReports } from '../auth/policies.js';
import { AppError } from '../common/errors/app-error.js';
import { today } from '../common/fields.js';
import { dateRange, type Period } from '../common/period.js';
import type { Prisma } from '../generated/prisma/client.js';
import { RequestsService } from '../indigents/requests.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const NAMED = { id: true, nameAr: true, nameEn: true } as const;

/** How many rows a dashboard shows of a list that has its own page */
const LATEST = 5;
/** How far back the dashboard looks for aid given despite a warning */
const RECENT_MS = 30 * 24 * 60 * 60 * 1000;

const thisMonth = () => dateRange({ from: `${today().slice(0, 7)}-01` });

/** Totals for the charity's report and the dashboards. Cancelled aid never counts (BR-6). */
@Injectable()
export class FiguresService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly requests: RequestsService,
  ) {}

  /** What the user's own charity gave, by category and month (FR-G2). */
  async charityReport(
    actor: Actor,
    { categoryId, ...period }: Period & { categoryId?: string },
  ) {
    return this.aidReport({
      ...ownAid(actor),
      categoryId,
      aidDate: dateRange(period),
    });
  }

  /** What all charities gave, by charity and area as well (FR-G3). */
  async platformReport(
    actor: Actor,
    { categoryId, charityId, districtId, ...period }: PlatformFilters,
  ) {
    const where: Prisma.AidWhereInput = {
      AND: visibleAid(actor),
      status: 'active',
      categoryId,
      charityId,
      indigent: districtId ? { districtId } : undefined,
      aidDate: dateRange(period),
    };
    const [report, byCharity, byPerson, homes] = await Promise.all([
      this.aidReport(where),
      this.prisma.aid.groupBy({
        by: ['charityId'],
        where,
        _count: true,
        _sum: { amount: true },
      }),
      this.prisma.aid.groupBy({
        by: ['indigentId'],
        where,
        _count: true,
        _sum: { amount: true },
      }),
      this.prisma.indigent.findMany({
        where: { aid: { some: where } },
        select: { id: true, district: { select: NAMED } },
      }),
    ]);
    const names = await this.prisma.charity.findMany({
      where: { id: { in: byCharity.map((group) => group.charityId) } },
      select: NAMED,
    });
    const areaOf = new Map(homes.map(({ id, district }) => [id, district]));
    // The null key holds people whose area is not known
    const areas = new Map<
      string | null,
      { area: Named | null; of: Totals[] }
    >();
    for (const group of byPerson) {
      const area = areaOf.get(group.indigentId) ?? null;
      const row = areas.get(area?.id ?? null) ?? { area, of: [] };
      row.of.push(totalsOf(group));
      areas.set(area?.id ?? null, row);
    }
    return {
      ...report,
      charities: byCharity
        .map((group) => ({
          ...names.find((one) => one.id === group.charityId)!,
          ...totalsOf(group),
        }))
        .sort(mostFirst),
      areas: [...areas.values()]
        .map(({ area, of }) => ({
          id: area?.id ?? null,
          nameAr: area?.nameAr ?? '',
          nameEn: area?.nameEn ?? null,
          people: of.length,
          times: sum(of, 'times'),
          money: sum(of, 'money'),
        }))
        .sort(mostFirst),
    };
  }

  /** Every charity by name, for the report's filter. */
  charityNames() {
    return this.prisma.charity.findMany({
      orderBy: [{ nameAr: 'asc' }, { id: 'asc' }],
      select: NAMED,
    });
  }

  private async aidReport(where: Prisma.AidWhereInput) {
    const [people, overridden, byCategory, byDay] = await Promise.all([
      this.prisma.indigent.count({ where: { aid: { some: where } } }),
      this.prisma.aid.count({
        where: { ...where, duplicateOverrideReason: { not: null } },
      }),
      this.prisma.aid.groupBy({
        by: ['categoryId'],
        where,
        _count: true,
        _sum: { amount: true },
      }),
      this.prisma.aid.groupBy({
        by: ['aidDate'],
        where,
        orderBy: { aidDate: 'asc' },
        _count: true,
        _sum: { amount: true },
      }),
    ]);
    const names = await this.prisma.aidCategory.findMany({
      where: { id: { in: byCategory.map((group) => group.categoryId) } },
      select: NAMED,
    });
    const categories = byCategory
      .map((group) => ({
        ...names.find((one) => one.id === group.categoryId)!,
        ...totalsOf(group),
      }))
      .sort(mostFirst);
    return {
      times: sum(categories, 'times'),
      money: sum(categories, 'money'),
      people,
      /** Given despite a warning that the person recently received the same */
      overridden,
      categories,
      months: byMonth(byDay),
    };
  }

  async charityDashboard(actor: Actor) {
    const own = ownAid(actor);
    const [people, aidThisMonth, latestAid, requests, openCases] =
      await Promise.all([
        this.prisma.indigent.count({ where: { aid: { some: own } } }),
        this.prisma.aid.count({ where: { ...own, aidDate: thisMonth() } }),
        this.prisma.aid.findMany({
          where: own,
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take: LATEST,
          select: {
            id: true,
            createdAt: true,
            amount: true,
            visibility: true,
            category: { select: NAMED },
            indigent: { select: { id: true, fullName: true } },
            recordedBy: { select: { fullName: true } },
          },
        }),
        this.requests.open(actor),
        this.prisma.fundraisingCase.count({ where: { status: 'open' } }),
      ]);
    return {
      people,
      aidThisMonth,
      latestAid: latestAid.map(({ amount, recordedBy, ...row }) => ({
        ...row,
        amount: amount?.toNumber() ?? null,
        recordedBy: recordedBy.fullName,
      })),
      requests,
      /** Of every charity, since all of them may contribute */
      openCases,
    };
  }

  /** Each part counts only what the reader may know of (FR-G3). */
  async platformDashboard(actor: Actor) {
    if (isCharityRole(actor.role)) throw AppError.forbidden();
    const aid: Prisma.AidWhereInput = {
      AND: visibleAid(actor),
      status: 'active',
    };
    const [
      charities,
      people,
      flagged,
      aidThisMonth,
      overridden,
      requests,
      reports,
    ] = await Promise.all([
      this.prisma.charity.count({ where: { status: 'active' } }),
      this.prisma.indigent.count(),
      this.prisma.indigent.count({ where: { isFlagged: true } }),
      this.prisma.aid.count({ where: { ...aid, aidDate: thisMonth() } }),
      this.prisma.aid.findMany({
        where: {
          ...aid,
          duplicateOverrideReason: { not: null },
          createdAt: { gte: new Date(Date.now() - RECENT_MS) },
        },
        select: { indigent: { select: { district: { select: NAMED } } } },
      }),
      can(actor, 'indigents.review') ? this.requests.waiting(actor) : null,
      can(actor, 'abuse.moderate') ? this.reportsWaiting(actor) : null,
    ]);
    return {
      charities,
      people,
      flagged,
      aidThisMonth,
      overridden: overridden.length,
      overriddenArea: mostCommon(
        overridden.flatMap(({ indigent }) => indigent.district ?? []),
      ),
      /** What waits for a decision; null without the permission to take it */
      requests,
      reports,
    };
  }

  private async reportsWaiting(actor: Actor) {
    const { _count, _min } = await this.prisma.abuseReport.aggregate({
      where: { AND: visibleReports(actor), status: 'pending' },
      _count: true,
      _min: { createdAt: true },
    });
    return { count: _count, oldest: _min.createdAt };
  }
}

function ownAid({ charityId }: Actor) {
  if (!charityId) throw AppError.forbidden();
  return { charityId, status: 'active' } satisfies Prisma.AidWhereInput;
}

type PlatformFilters = Period & {
  categoryId?: string;
  charityId?: string;
  /** Where the people live, not where the charity is */
  districtId?: string;
};

interface Named {
  id: string;
  nameAr: string;
  nameEn: string | null;
}

interface Totals {
  times: number;
  money: number;
}

const totalsOf = (group: {
  _count: number;
  _sum: { amount: Prisma.Decimal | null };
}): Totals => ({
  times: group._count,
  money: group._sum.amount?.toNumber() ?? 0,
});

const mostFirst = (
  a: Totals & { nameAr: string },
  b: Totals & { nameAr: string },
) => b.times - a.times || a.nameAr.localeCompare(b.nameAr);

/** Adds money in whole piastres, so that decimals do not drift. */
const sum = (rows: Totals[], key: keyof Totals) =>
  rows.reduce((total, row) => total + Math.round(row[key] * 100), 0) / 100;

/** Every month (YYYY-MM) from the first with aid to the last, the empty ones too. */
function byMonth(days: (Parameters<typeof totalsOf>[0] & { aidDate: Date })[]) {
  const months = new Map<string, Totals[]>();
  if (days.length) {
    const month = new Date(days[0].aidDate);
    month.setUTCDate(1);
    for (
      ;
      month <= days.at(-1)!.aidDate;
      month.setUTCMonth(month.getUTCMonth() + 1)
    )
      months.set(monthOf(month), []);
  }
  for (const day of days) months.get(monthOf(day.aidDate))!.push(totalsOf(day));
  return [...months].map(([month, rows]) => ({
    month,
    times: sum(rows, 'times'),
    money: sum(rows, 'money'),
  }));
}

const monthOf = (day: Date) => day.toISOString().slice(0, 7);

function mostCommon<T extends { id: string }>(items: T[]): T | null {
  const counts = new Map<string, number>();
  for (const { id } of items) counts.set(id, (counts.get(id) ?? 0) + 1);
  const [top] = [...counts].sort(([, a], [, b]) => b - a);
  return top ? items.find((item) => item.id === top[0])! : null;
}
