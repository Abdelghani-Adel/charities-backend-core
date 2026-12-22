import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { type Actor, isCharityRole } from '../auth/actor.js';
import { visibleAid } from '../auth/policies.js';
import { AppError, ErrorCode } from '../common/errors/app-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { UnitType } from '../generated/prisma/enums.js';
import { PAGE_SIZE, paging } from '../common/paging.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import type {
  AidHistory,
  AidList,
  CorrectAid,
  RecordAid,
} from './aid.schemas.js';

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
  status: true,
  cancelReason: true,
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
      const category = await this.offeredCategory(categoryId, tx);
      const ids = people.map((p) => p.indigentId);
      const known = await tx.indigent.count({ where: { id: { in: ids } } });
      if (known !== ids.length) throw AppError.notFound('Indigent');

      const similar = await this.similar(
        actor,
        { ids, categoryId, aidDate, days: category.duplicateWindowDays },
        tx,
      );
      if (people.some((p) => similar.has(p.indigentId) && !p.reason))
        throw duplicateAid(category.duplicateWindowDays, similar);

      const batchId = people.length > 1 ? randomUUID() : null;
      const rows = people.map(({ indigentId, reason }) => ({
        ...details,
        id: randomUUID(),
        indigentId,
        charityId,
        categoryId,
        ...measured(category, value),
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
   * Corrects one of the charity's own records (FR-D6). A new category or date
   * is checked for similar aid again, and the reason then answers that check;
   * otherwise the reason given when it was recorded stays.
   */
  async correct(actor: Actor, id: string, input: CorrectAid) {
    const { value, reason, aidDate: day, ...details } = input;
    await this.prisma.$transaction(async (tx) => {
      const current = await this.ownActive(actor, id, tx);
      const aidDate = fromDay(day);
      const moved =
        details.categoryId !== current.categoryId ||
        day !== toDay(current.aidDate);
      // The category on record stays allowed after it is switched off
      const category =
        details.categoryId === current.categoryId
          ? current.category
          : await this.offeredCategory(details.categoryId, tx);

      let { duplicateOverrideReason } = current;
      if (moved) {
        const days = category.duplicateWindowDays;
        const similar = await this.similar(
          actor,
          {
            ids: [current.indigentId],
            categoryId: category.id,
            aidDate,
            days,
            except: id,
          },
          tx,
        );
        if (similar.size && !reason) throw duplicateAid(days, similar);
        duplicateOverrideReason = similar.size ? (reason ?? null) : null;
      }

      const was = {
        categoryId: current.categoryId,
        aidDate: toDay(current.aidDate),
        amount: current.amount?.toNumber() ?? null,
        quantity: current.quantity?.toNumber() ?? null,
        description: current.description,
        notes: current.notes,
        visibility: current.visibility,
        duplicateOverrideReason: current.duplicateOverrideReason,
      };
      const next = {
        ...details,
        description: details.description ?? null,
        notes: details.notes ?? null,
        aidDate: day,
        ...measured(category, value),
        duplicateOverrideReason,
      };
      const changed = (Object.keys(was) as (keyof typeof was)[]).filter(
        (key) => was[key] !== next[key],
      );
      if (!changed.length) return;
      await tx.aid.update({ where: { id }, data: { ...next, aidDate } });
      const pick = (values: typeof was) =>
        Object.fromEntries(changed.map((key) => [key, values[key]]));
      await this.audit.record(
        {
          action: 'aid.corrected',
          entityType: 'aid',
          entityId: id,
          before: pick(was),
          after: pick(next),
        },
        tx,
      );
    });
  }

  /** Cancelled aid stays in the lists, marked, but no longer counts or warns (BR-6). */
  async cancel(actor: Actor, id: string, reason: string) {
    await this.prisma.$transaction(async (tx) => {
      await this.ownActive(actor, id, tx);
      await tx.aid.update({
        where: { id },
        data: {
          status: 'cancelled',
          cancelReason: reason,
          cancelledById: actor.id,
          cancelledAt: new Date(),
        },
      });
      await this.audit.record(
        {
          action: 'aid.cancelled',
          entityType: 'aid',
          entityId: id,
          before: { status: 'active' },
          after: { status: 'cancelled', cancelReason: reason },
        },
        tx,
      );
    });
  }

  /**
   * A record the actor's charity may still change, locked until the transaction
   * ends. Another charity's is "not found", so ids tell nothing about private aid.
   */
  private async ownActive(actor: Actor, id: string, tx: Tx) {
    const { charityId } = actor;
    if (!charityId) throw AppError.forbidden();
    await tx.$queryRaw`SELECT id FROM aid WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.aid.findFirst({
      where: { id, charityId },
      include: { category: true },
    });
    if (!row) throw AppError.notFound('Aid');
    if (row.status !== 'active')
      throw AppError.conflict('Aid is cancelled', { field: 'aid' });
    return row;
  }

  private async offeredCategory(id: string, tx: Tx) {
    const category = await tx.aidCategory.findUnique({ where: { id } });
    if (!category?.isActive)
      throw AppError.conflict('Not offered any more', { field: 'aidCategory' });
    return category;
  }

  /**
   * Aid of the same category within the category's window, by person. Counts
   * both ways from the date, so aid entered late is compared with what was
   * given after it too. Only aid the user may see: another charity's private
   * aid must not even cause a warning (BR-3).
   */
  private async similar(
    actor: Actor,
    aid: {
      ids: string[];
      categoryId: string;
      aidDate: Date;
      days: number;
      /** The record being corrected does not warn about itself */
      except?: string;
    },
    tx: Tx,
  ) {
    const rows = await tx.aid.findMany({
      where: {
        AND: visibleAid(actor),
        id: aid.except && { not: aid.except },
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
      aidDate: month ? monthRange(month) : undefined,
    };
    const [totals, rows] = await Promise.all([
      this.prisma.aid.groupBy({
        by: ['status'],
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
    const active = totals.find((group) => group.status === 'active');
    const cancelled =
      totals.find((group) => group.status === 'cancelled')?._count ?? 0;
    return {
      total: (active?._count ?? 0) + cancelled,
      /** How many of them are cancelled; their money is not counted */
      cancelled,
      money: active?._sum.amount?.toNumber() ?? 0,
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

  /** The reasons for giving again and for cancelling are for the charity that wrote them and the platform. */
  private forReader(actor: Actor, row: Row) {
    const item = toItem(row);
    const own = row.charity.id === actor.charityId;
    return own || !isCharityRole(actor.role)
      ? item
      : { ...item, duplicateOverrideReason: null, cancelReason: null };
  }
}

/** The value goes in the column the category is measured in. */
const measured = ({ unitType }: { unitType: UnitType }, value: number) => ({
  amount: unitType === 'money' ? value : null,
  quantity: unitType === 'quantity' ? value : null,
});

const duplicateAid = (days: number, similar: Map<string, unknown>) =>
  new AppError(
    ErrorCode.DUPLICATE_AID,
    HttpStatus.CONFLICT,
    'Similar aid was given recently',
    {
      days,
      warnings: [...similar].map(([indigentId, aid]) => ({ indigentId, aid })),
    },
  );

function monthRange(month: string) {
  const start = fromDay(`${month}-01`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return { gte: start, lt: end };
}
