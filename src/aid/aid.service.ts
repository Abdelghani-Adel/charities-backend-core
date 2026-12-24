import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { type Actor, isCharityRole } from '../auth/actor.js';
import { visibleAid } from '../auth/policies.js';
import { AppError, ErrorCode } from '../common/errors/app-error.js';
import type { Aid, AidCategory, Prisma } from '../generated/prisma/client.js';
import type { UnitType } from '../generated/prisma/enums.js';
import { PAGE_SIZE, paging } from '../common/paging.js';
import { dateRange, type Period } from '../common/period.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import type {
  AidHistory,
  AidList,
  CorrectAid,
  RecordAid,
} from './aid.schemas.js';

const NAMED = { id: true, nameAr: true, nameEn: true } as const;

/** The columns of aid as the API sends it, through `toItem` */
export const ROW = {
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
  createdAt: true,
  requests: {
    where: { status: { in: ['pending', 'changes_requested'] } },
    orderBy: { submittedAt: 'desc' },
    take: 1,
    select: { id: true, status: true },
  },
} satisfies Prisma.AidSelect;
type Row = Prisma.AidGetPayload<{ select: typeof ROW }>;

const LATEST = [
  { aidDate: 'desc' },
  { createdAt: 'desc' },
  { id: 'asc' },
] satisfies Prisma.AidOrderByWithRelationInput[];

export const toItem = <T extends Row>({ createdAt, requests, ...row }: T) => ({
  ...row,
  /** Its charity now needs a request to change it */
  locked: isLocked({ createdAt }),
  /** The latest request to change it that is still open */
  request: requests[0] ?? null,
  aidDate: toDay(row.aidDate),
  amount: row.amount?.toNumber() ?? null,
  quantity: row.quantity?.toNumber() ?? null,
});

export const toDay = (date: Date) => date.toISOString().slice(0, 10);
export const fromDay = (day: string) => new Date(`${day}T00:00:00Z`);
const addDays = (date: Date, days: number) =>
  new Date(date.getTime() + days * 86_400_000);

/** How long a charity may correct or cancel its aid without asking (FR-D6) */
const UNLOCKED_MS = 24 * 60 * 60 * 1000;
const isLocked = ({ createdAt }: { createdAt: Date }) =>
  Date.now() - createdAt.getTime() >= UNLOCKED_MS;
const assertUnlocked = (row: { createdAt: Date }) => {
  if (isLocked(row))
    throw AppError.conflict('Needs a request now', { field: 'aidLocked' });
};

/** What a correction can change, as the audit log and requests store it */
const valuesOf = (
  row: Pick<
    Aid,
    | 'categoryId'
    | 'aidDate'
    | 'amount'
    | 'quantity'
    | 'description'
    | 'notes'
    | 'visibility'
    | 'duplicateOverrideReason'
  >,
) => ({
  categoryId: row.categoryId,
  aidDate: toDay(row.aidDate),
  amount: row.amount?.toNumber() ?? null,
  quantity: row.quantity?.toNumber() ?? null,
  description: row.description,
  notes: row.notes,
  visibility: row.visibility,
  duplicateOverrideReason: row.duplicateOverrideReason,
});
type AidValues = ReturnType<typeof valuesOf>;

/** The changed fields only */
export interface AidChange {
  before: Partial<AidValues>;
  after: Partial<AidValues>;
}

const pick = (values: AidValues, changed: object) =>
  Object.fromEntries(
    Object.entries(values).filter(([key]) => key in changed),
  ) as Partial<AidValues>;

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
    return this.prisma.$transaction(async (tx) => {
      const category = await this.offeredCategory(input.categoryId, tx);
      const batchId = input.people.length > 1 ? randomUUID() : null;
      return { records: await this.save(actor, input, category, batchId, tx) };
    });
  }

  /** The same inside a transaction, with a category that was checked before. */
  async save(
    actor: Actor,
    input: RecordAid,
    category: AidCategory,
    batchId: string | null,
    tx: Tx,
  ) {
    const { people, value, categoryId, aidDate: day, ...details } = input;
    const { charityId } = actor;
    if (!charityId) throw AppError.forbidden();
    const aidDate = fromDay(day);
    const ids = people.map((p) => p.indigentId);
    await this.lockPeople(ids, tx);

    const similar = await this.similar(
      actor,
      { ids, categoryId, aidDate, days: category.duplicateWindowDays },
      tx,
    );
    if (people.some((p) => similar.has(p.indigentId) && !p.reason))
      throw duplicateAid(category.duplicateWindowDays, similar);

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
    return rows.map((row) => ({
      id: row.id,
      indigentId: row.indigentId,
      warned: similar.has(row.indigentId),
    }));
  }

  /** Corrects one of the charity's own records, within a day of recording it (FR-D6). */
  async correct(actor: Actor, id: string, input: CorrectAid) {
    await this.prisma.$transaction(async (tx) => {
      const current = await this.ownActive(actor, id, tx);
      assertUnlocked(current);
      await this.apply(id, await this.planned(actor, current, input, tx), tx);
    });
  }

  /** The same for cancelling. */
  async cancel(actor: Actor, id: string, reason: string) {
    await this.prisma.$transaction(async (tx) => {
      assertUnlocked(await this.ownActive(actor, id, tx));
      await this.markCancelled(actor, id, reason, tx);
    });
  }

  /**
   * What to store for a request to change older aid: who received it, and for a
   * correction the changed fields, checked as if the charity saved them now.
   */
  async forRequest(
    actor: Actor,
    id: string,
    input: CorrectAid | null,
    tx: Tx,
  ): Promise<AidChange & { indigentId: string }> {
    const current = await this.ownActive(actor, id, tx);
    if (!isLocked(current))
      throw AppError.conflict('Can still be changed directly', {
        field: 'aidUnlocked',
      });
    const change = input
      ? await this.planned(actor, current, input, tx)
      : { before: {}, after: {} };
    return { ...change, indigentId: current.indigentId };
  }

  /** Carries out an approved request and returns the values it replaced. */
  async applyRequest(
    actor: Actor,
    id: string,
    request: { cancel: boolean; after: Partial<AidValues>; reason: string },
    tx: Tx,
  ) {
    const current = await this.activeRow({ id }, tx);
    const { after, reason } = request;
    if (request.cancel) {
      await this.markCancelled(actor, id, reason, tx);
      return {};
    }
    const before = pick(valuesOf(current), after);
    await this.apply(id, { before, after }, tx);
    return before;
  }

  /**
   * A request about aid as its reader sees it: the record, both sides of a
   * correction, and for whoever decides, similar aid near the new category and
   * date. While it is open, "before" is what the record says now.
   */
  async describeRequest(
    actor: Actor,
    id: string,
    { before, after }: AidChange,
    open: boolean,
  ) {
    const row = await this.prisma.aid.findFirstOrThrow({
      where: { id, AND: visibleAid(actor) },
      select: { ...ROW, indigentId: true, categoryId: true },
    });
    const { indigentId, categoryId, ...shown } = row;
    const was = open ? pick(valuesOf(row), after) : before;
    const categories = await this.prisma.aidCategory.findMany({
      where: {
        id: {
          in: [was.categoryId, after.categoryId, categoryId].filter(
            (one) => one !== undefined,
          ),
        },
      },
    });
    const byId = new Map(categories.map((one) => [one.id, one]));
    const named = (side: Partial<AidValues>) => {
      const category = side.categoryId && byId.get(side.categoryId);
      if (!category) return side;
      const { nameAr, nameEn } = category;
      return { ...side, category: { id: category.id, nameAr, nameEn } };
    };

    const moved = 'categoryId' in after || 'aidDate' in after;
    const target = after.categoryId ?? categoryId;
    const similar =
      open && moved && !isCharityRole(actor.role)
        ? await this.similar(
            actor,
            {
              ids: [indigentId],
              categoryId: target,
              aidDate: after.aidDate ? fromDay(after.aidDate) : row.aidDate,
              days: byId.get(target)!.duplicateWindowDays,
              except: id,
            },
            this.prisma,
          )
        : undefined;
    return {
      aid: this.forReader(actor, shown),
      before: named(was),
      after: named(after),
      similar: similar?.get(indigentId) ?? [],
    };
  }

  /**
   * The fields a correction changes. A new category or date is checked for
   * similar aid again, and the reason then answers that check; otherwise the
   * reason given when it was recorded stays.
   */
  private async planned(
    actor: Actor,
    current: Prisma.AidGetPayload<{ include: { category: true } }>,
    input: CorrectAid,
    tx: Tx,
  ): Promise<AidChange> {
    const { value, reason, aidDate: day, ...details } = input;
    const moved =
      details.categoryId !== current.categoryId ||
      day !== toDay(current.aidDate);
    if (
      moved ||
      value !== (current.amount ?? current.quantity)?.toNumber() ||
      details.visibility !== current.visibility
    )
      await assertNotDistributed(current.id, tx);
    // The category on record stays allowed after it is switched off
    const category =
      details.categoryId === current.categoryId
        ? current.category
        : await this.offeredCategory(details.categoryId, tx);

    let { duplicateOverrideReason } = current;
    if (moved) {
      await this.lockPeople([current.indigentId], tx);
      const days = category.duplicateWindowDays;
      const similar = await this.similar(
        actor,
        {
          ids: [current.indigentId],
          categoryId: category.id,
          aidDate: fromDay(day),
          days,
          except: current.id,
        },
        tx,
      );
      if (similar.size && !reason) throw duplicateAid(days, similar);
      duplicateOverrideReason = similar.size ? (reason ?? null) : null;
    }

    const was = valuesOf(current);
    const next: AidValues = {
      ...details,
      description: details.description ?? null,
      notes: details.notes ?? null,
      aidDate: day,
      ...measured(category, value),
      duplicateOverrideReason,
    };
    const changed = Object.fromEntries(
      Object.entries(next).filter(
        ([key, now]) => was[key as keyof AidValues] !== now,
      ),
    ) as Partial<AidValues>;
    return { before: pick(was, changed), after: changed };
  }

  /**
   * Aid for the same person is saved one at a time, or two saves at the same
   * moment would each miss the other in the duplicate check. In one order, so
   * two lists with the same people never wait for each other.
   */
  private async lockPeople(ids: string[], tx: Tx) {
    const known = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM indigents WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
    if (known.length !== ids.length) throw AppError.notFound('Indigent');
  }

  private async apply(id: string, { before, after }: AidChange, tx: Tx) {
    if (!Object.keys(after).length) return;
    const { aidDate, ...columns } = after;
    await tx.aid.update({
      where: { id },
      data: { ...columns, aidDate: aidDate && fromDay(aidDate) },
    });
    await this.audit.record(
      {
        action: 'aid.corrected',
        entityType: 'aid',
        entityId: id,
        before,
        after,
      },
      tx,
    );
  }

  /** Cancelled aid stays in the lists, marked, but no longer counts or warns (BR-6). */
  private async markCancelled(
    actor: Actor,
    id: string,
    reason: string,
    tx: Tx,
  ) {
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
  }

  /** The charity's own record. Another charity's is "not found", so ids tell nothing about private aid. */
  private ownActive({ charityId }: Actor, id: string, tx: Tx) {
    if (!charityId) throw AppError.forbidden();
    return this.activeRow({ id, charityId }, tx);
  }

  /** A record that is not cancelled, locked until the transaction ends. */
  private async activeRow(where: { id: string; charityId?: string }, tx: Tx) {
    await tx.$queryRaw`SELECT id FROM aid WHERE id = ${where.id}::uuid FOR UPDATE`;
    const row = await tx.aid.findFirst({ where, include: { category: true } });
    if (!row) throw AppError.notFound('Aid');
    if (row.status !== 'active')
      throw AppError.conflict('Aid is cancelled', { field: 'aid' });
    return row;
  }

  async offeredCategory(id: string, tx: Tx) {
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
  async similar(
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
  async list(actor: Actor, { month, page, size, ...filters }: AidList) {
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
        ...paging(page, size),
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
      pageSize: size,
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

  /** Everything they received in a period that was not cancelled, for their printed file (FR-G1). */
  async received(
    actor: Actor,
    indigentId: string,
    { categoryId, ...period }: Period & { categoryId?: string },
  ) {
    const rows = await this.prisma.aid.findMany({
      where: {
        AND: visibleAid(actor),
        indigentId,
        categoryId,
        status: 'active',
        aidDate: dateRange(period),
      },
      orderBy: LATEST,
      select: ROW,
    });
    return rows.map((row) => this.forReader(actor, row));
  }

  /** Requests, and the reasons for giving again and for cancelling, are for the charity that wrote them and the platform. */
  private forReader(actor: Actor, row: Row) {
    const item = toItem(row);
    const own = row.charity.id === actor.charityId;
    return own || !isCharityRole(actor.role)
      ? item
      : {
          ...item,
          duplicateOverrideReason: null,
          cancelReason: null,
          request: null,
        };
  }
}

/** What a distribution gave follows the distribution; only the texts of one record can differ. */
async function assertNotDistributed(aidId: string, tx: Tx) {
  if (await tx.distributionPerson.count({ where: { aidId } }))
    throw AppError.conflict('Given at a distribution', {
      field: 'distributionStarted',
    });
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
