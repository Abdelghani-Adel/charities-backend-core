import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { type Actor, isCharityRole } from '../auth/actor.js';
import { visibleAid } from '../auth/policies.js';
import { AppError, ErrorCode } from '../common/errors/app-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PAGE_SIZE, paging } from '../indigents/indigents.schemas.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import type { AidHistory, AidList, RecordAid } from './aid.schemas.js';

const NAMED = { id: true, nameAr: true, nameEn: true } as const;

const ROW = {
  id: true,
  aidDate: true,
  amount: true,
  quantity: true,
  description: true,
  notes: true,
  visibility: true,
  duplicateOverrideReason: true,
  category: { select: NAMED },
  charity: { select: NAMED },
} satisfies Prisma.AidSelect;
type Row = Prisma.AidGetPayload<{ select: typeof ROW }>;

const LATEST = [
  { aidDate: 'desc' },
  { createdAt: 'desc' },
  { id: 'asc' },
] satisfies Prisma.AidOrderByWithRelationInput[];

const toItem = <T extends Row>(row: T) => ({
  ...row,
  aidDate: toDay(row.aidDate),
  amount: row.amount?.toNumber() ?? null,
  quantity: row.quantity?.toNumber() ?? null,
});

const toDay = (date: Date) => date.toISOString().slice(0, 10);
const fromDay = (day: string) => new Date(`${day}T00:00:00Z`);
const addDays = (date: Date, days: number) =>
  new Date(date.getTime() + days * 86_400_000);

@Injectable()
export class AidService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Records the same aid for each person, one record each (BR-7). When someone
   * recently received the same and no reason was given for them, nothing is
   * saved and the answer lists what they received (FR-D5, FR-D8).
   */
  async record(actor: Actor, input: RecordAid) {
    const { people, value, categoryId, aidDate: day, ...details } = input;
    const { charityId } = actor;
    if (!charityId) throw AppError.forbidden();
    const aidDate = fromDay(day);

    return this.prisma.$transaction(async (tx) => {
      const category = await tx.aidCategory.findUnique({
        where: { id: categoryId },
      });
      if (!category?.isActive) {
        throw AppError.conflict('Not offered any more', {
          field: 'aidCategory',
        });
      }
      const ids = people.map((p) => p.indigentId);
      const known = await tx.indigent.count({ where: { id: { in: ids } } });
      if (known !== ids.length) throw AppError.notFound('Indigent');

      const similar = await this.similar(
        actor,
        { ids, categoryId, aidDate, days: category.duplicateWindowDays },
        tx,
      );
      if (people.some((p) => similar.has(p.indigentId) && !p.reason)) {
        throw new AppError(
          ErrorCode.DUPLICATE_AID,
          HttpStatus.CONFLICT,
          'Similar aid was given recently',
          {
            days: category.duplicateWindowDays,
            warnings: [...similar].map(([indigentId, aid]) => ({
              indigentId,
              aid,
            })),
          },
        );
      }

      const batchId = people.length > 1 ? randomUUID() : null;
      const rows = people.map(({ indigentId, reason }) => ({
        ...details,
        id: randomUUID(),
        indigentId,
        charityId,
        categoryId,
        amount: category.unitType === 'money' ? value : null,
        quantity: category.unitType === 'quantity' ? value : null,
        aidDate,
        // A reason answers a warning; without one there is nothing to answer
        duplicateOverrideReason: similar.has(indigentId) ? reason : null,
        batchId,
        recordedById: actor.id,
      }));
      await tx.aid.createMany({ data: rows });
      await this.audit.recordMany(
        rows.map(({ id, ...after }) => ({
          action: 'aid.recorded',
          entityType: 'aid',
          entityId: id,
          after: { ...after, aidDate: day },
        })),
        tx,
      );
      return {
        records: rows.map((row) => ({
          id: row.id,
          indigentId: row.indigentId,
          warned: similar.has(row.indigentId),
        })),
      };
    });
  }

  /**
   * Aid of the same category within the category's window, by person. Counts
   * both ways from the date, so aid entered late is compared with what was
   * given after it too. Only aid the user may see: another charity's private
   * aid must not even cause a warning (BR-3).
   */
  private async similar(
    actor: Actor,
    aid: { ids: string[]; categoryId: string; aidDate: Date; days: number },
    tx: Tx,
  ) {
    const rows = await tx.aid.findMany({
      where: {
        AND: visibleAid(actor),
        status: 'active',
        indigentId: { in: aid.ids },
        categoryId: aid.categoryId,
        aidDate: {
          gte: addDays(aid.aidDate, -aid.days),
          lte: addDays(aid.aidDate, aid.days),
        },
      },
      orderBy: LATEST,
      select: { ...ROW, indigentId: true },
    });
    const byPerson = new Map<string, ReturnType<typeof this.forReader>[]>();
    for (const { indigentId, ...row } of rows) {
      const found = byPerson.get(indigentId) ?? [];
      found.push(this.forReader(actor, row));
      byPerson.set(indigentId, found);
    }
    return byPerson;
  }

  /** What the user's own charity gave, newest first. */
  async list(actor: Actor, { month, page, ...filters }: AidList) {
    const { charityId } = actor;
    if (!charityId) throw AppError.forbidden();
    const where: Prisma.AidWhereInput = {
      ...filters,
      charityId,
      status: 'active',
      aidDate: month ? monthRange(month) : undefined,
    };
    const [totals, rows] = await Promise.all([
      this.prisma.aid.aggregate({
        where,
        _count: true,
        _sum: { amount: true },
      }),
      this.prisma.aid.findMany({
        where,
        orderBy: LATEST,
        ...paging(page),
        select: {
          ...ROW,
          indigent: { select: { id: true, fullName: true } },
          recordedBy: { select: { fullName: true } },
        },
      }),
    ]);
    return {
      total: totals._count,
      money: totals._sum.amount?.toNumber() ?? 0,
      pageSize: PAGE_SIZE,
      items: rows.map(({ recordedBy, ...row }) => ({
        ...toItem(row),
        recordedBy: recordedBy.fullName,
      })),
    };
  }

  /** What a person received, as far as the user may see it (UC-05). */
  async history(
    actor: Actor,
    indigentId: string,
    { categoryId, page }: AidHistory,
  ) {
    const where: Prisma.AidWhereInput = {
      AND: visibleAid(actor),
      indigentId,
      categoryId,
      status: 'active',
    };
    const [person, total, rows] = await Promise.all([
      this.prisma.indigent.count({ where: { id: indigentId } }),
      this.prisma.aid.count({ where }),
      this.prisma.aid.findMany({
        where,
        orderBy: LATEST,
        ...paging(page),
        select: ROW,
      }),
    ]);
    if (!person) throw AppError.notFound('Indigent');
    return {
      total,
      pageSize: PAGE_SIZE,
      items: rows.map((row) => this.forReader(actor, row)),
    };
  }

  /** The reason for giving again is for the charity that wrote it and the platform. */
  private forReader(actor: Actor, row: Row) {
    const item = toItem(row);
    const own = row.charity.id === actor.charityId;
    return own || !isCharityRole(actor.role)
      ? item
      : { ...item, duplicateOverrideReason: null };
  }
}

function monthRange(month: string) {
  const start = fromDay(`${month}-01`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return { gte: start, lt: end };
}
