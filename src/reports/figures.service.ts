import { Injectable } from '@nestjs/common';
import { type Actor, can, isCharityRole } from '../auth/actor.js';
import { visibleAid, visibleReports } from '../auth/policies.js';
import { AppError } from '../common/errors/app-error.js';
import { today } from '../common/fields.js';
import { dateRange } from '../common/period.js';
import type { Prisma } from '../generated/prisma/client.js';
import { RequestsService } from '../indigents/requests.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const NAMED = { id: true, nameAr: true, nameEn: true } as const;

/** How many rows a dashboard shows of a list that has its own page */
const LATEST = 5;
/** How far back the dashboard looks for aid given despite a warning */
const RECENT_MS = 30 * 24 * 60 * 60 * 1000;

const thisMonth = () => dateRange({ from: `${today().slice(0, 7)}-01` });

/** Totals for the dashboards. Cancelled aid never counts (BR-6). */
@Injectable()
export class FiguresService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly requests: RequestsService,
  ) {}

  /** Null for what the reader's permissions do not cover. */
  async charityDashboard(actor: Actor) {
    if (!isCharityRole(actor.role)) throw AppError.forbidden();
    const aid = can(actor, 'aid.record');
    const registry = can(actor, 'indigents.search');
    const own = ownAid(actor);
    const [people, aidThisMonth, latestAid, requests, openCases] =
      await Promise.all([
        aid
          ? this.prisma.indigent.count({ where: { aid: { some: own } } })
          : null,
        aid
          ? this.prisma.aid.count({ where: { ...own, aidDate: thisMonth() } })
          : null,
        aid
          ? this.prisma.aid.findMany({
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
            })
          : null,
        aid || can(actor, 'indigents.request')
          ? this.requests.open(actor)
          : null,
        registry
          ? this.prisma.fundraisingCase.count({ where: { status: 'open' } })
          : null,
      ]);
    return {
      people,
      aidThisMonth,
      latestAid:
        latestAid?.map(({ amount, recordedBy, ...row }) => ({
          ...row,
          amount: amount?.toNumber() ?? null,
          recordedBy: recordedBy.fullName,
        })) ?? null,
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

function mostCommon<T extends { id: string }>(items: T[]): T | null {
  const counts = new Map<string, number>();
  for (const { id } of items) counts.set(id, (counts.get(id) ?? 0) + 1);
  const [top] = [...counts].sort(([, a], [, b]) => b - a);
  return top ? items.find((item) => item.id === top[0])! : null;
}
