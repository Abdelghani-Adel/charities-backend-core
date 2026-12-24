import { Injectable } from '@nestjs/common';
import {
  AidService,
  fromDay,
  ROW as AID_ROW,
  toDay,
  toItem as toAid,
} from '../aid/aid.service.js';
import type { AuditAction } from '../audit/audit.actions.js';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { AppError } from '../common/errors/app-error.js';
import { today } from '../common/fields.js';
import { paging } from '../common/paging.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { DistributionStatus } from '../generated/prisma/enums.js';
import { matchesText, searchFilter } from '../indigents/indigents.service.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import {
  type DistributionInput,
  type DistributionList,
  type Matching,
  MAX_LISTED,
  type PeopleList,
  type Receive,
  type Sheet,
} from './distributions.schemas.js';

const NAMED = { id: true, nameAr: true, nameEn: true } as const;

const FULL = {
  category: true,
  createdBy: { select: { fullName: true } },
} satisfies Prisma.DistributionInclude;
type Full = Prisma.DistributionGetPayload<{ include: typeof FULL }>;

/** Someone whose aid was cancelled again has not received. */
const RECEIVED = {
  aid: { status: 'active' },
} satisfies Prisma.DistributionPersonWhereInput;
const WAITING = {
  OR: [{ aidId: null }, { aid: { status: 'cancelled' } }],
} satisfies Prisma.DistributionPersonWhereInput;

/** Fixed once someone has received: their aid carries these, or came after the first day */
const FIXED = ['date', 'categoryId', 'value', 'visibility'] as const;

const valuesOf = (row: Omit<Full, keyof typeof FULL>): DistributionInput => ({
  name: row.name,
  date: toDay(row.date),
  place: row.place,
  categoryId: row.categoryId,
  value: row.value.toNumber(),
  stock: row.stock?.toNumber() ?? null,
  description: row.description,
  visibility: row.visibility,
});

const STATUS_ACTION = {
  open: 'distribution.reopened',
  closed: 'distribution.closed',
  cancelled: 'distribution.cancelled',
} as const satisfies Record<DistributionStatus, AuditAction>;

const refuse = (message: string, field: string) =>
  AppError.conflict(message, { field });

/**
 * A charity hands the same aid to many people, over as many days as it takes.
 * The list is prepared before; then each person is marked as received, which
 * records normal aid for them, dated the day they received, with the usual
 * warning, visibility and 24-hour rule.
 */
@Injectable()
export class DistributionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly aid: AidService,
    private readonly audit: AuditService,
  ) {}

  async create(actor: Actor, input: DistributionInput) {
    const charityId = charityOf(actor);
    return this.prisma.$transaction(async (tx) => {
      await this.aid.offeredCategory(input.categoryId, tx);
      const { id } = await tx.distribution.create({
        data: {
          ...input,
          date: fromDay(input.date),
          charityId,
          createdById: actor.id,
        },
      });
      await this.record('distribution.created', id, { after: input }, tx);
      return { id };
    });
  }

  async list(actor: Actor, { status, page, size }: DistributionList) {
    const charityId = charityOf(actor);
    const [groups, rows] = await Promise.all([
      this.prisma.distribution.groupBy({
        by: ['status'],
        where: { charityId },
        _count: true,
      }),
      this.prisma.distribution.findMany({
        where: { charityId, status },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
        ...paging(page, size),
        include: {
          category: { select: { ...NAMED, unitType: true } },
          _count: { select: { people: true } },
        },
      }),
    ]);
    const received = await this.prisma.distributionPerson.groupBy({
      by: ['distributionId'],
      where: { distributionId: { in: rows.map((row) => row.id) }, ...RECEIVED },
      _count: true,
    });
    const receivedAt = new Map(
      received.map((one) => [one.distributionId, one._count]),
    );
    const counts = { open: 0, closed: 0, cancelled: 0 };
    for (const group of groups) counts[group.status] = group._count;
    return {
      counts,
      total: status
        ? counts[status]
        : counts.open + counts.closed + counts.cancelled,
      pageSize: size,
      items: rows.map((row) => ({
        id: row.id,
        ...valuesOf(row),
        status: row.status,
        category: row.category,
        listed: row._count.people,
        received: receivedAt.get(row.id) ?? 0,
      })),
    };
  }

  /** One distribution with its figures. */
  async get(actor: Actor, id: string) {
    const row = await this.own(actor, id);
    const [listed, waiting, given] = await Promise.all([
      this.prisma.distributionPerson.count({ where: { distributionId: id } }),
      this.prisma.distributionPerson.findMany({
        where: { distributionId: id, ...WAITING },
        select: { indigentId: true, reason: true },
      }),
      this.prisma.aid.groupBy({
        by: ['aidDate'],
        where: { distribution: { distributionId: id }, status: 'active' },
        orderBy: { aidDate: 'asc' },
        _sum: { amount: true, quantity: true },
        _count: true,
      }),
    ]);
    const recent = await this.recent(
      actor,
      row,
      waiting.map((one) => one.indigentId),
    );
    const measure = row.category.unitType === 'money' ? 'amount' : 'quantity';
    const { nameAr, nameEn, unitType, duplicateWindowDays } = row.category;
    return {
      id,
      ...valuesOf(row),
      status: row.status,
      category: {
        id: row.categoryId,
        nameAr,
        nameEn,
        unitType,
        duplicateWindowDays,
      },
      createdBy: row.createdBy.fullName,
      /** People can be marked: it is open and its first day has come */
      started: row.status === 'open' && toDay(row.date) <= today(),
      listed,
      received: listed - waiting.length,
      /** Handed out so far, in what the category is measured in */
      given: given.reduce(
        (sum, one) => sum + (one._sum[measure]?.toNumber() ?? 0),
        0,
      ),
      /** How many received on each day so far */
      days: given.map((one) => ({
        date: toDay(one.aidDate),
        received: one._count,
      })),
      /** Waiting people who recently received the same */
      recent: recent.size,
      /** Those of them nobody has written a reason for */
      undecided: waiting.filter(
        (one) => recent.has(one.indigentId) && !one.reason,
      ).length,
    };
  }

  async update(actor: Actor, id: string, input: DistributionInput) {
    await this.prisma.$transaction(async (tx) => {
      const before = valuesOf(await this.lockOpen(actor, id, 'UPDATE', tx));
      const changed = (
        Object.keys(before) as (keyof DistributionInput)[]
      ).filter((key) => before[key] !== input[key]);
      if (!changed.length) return;
      if (FIXED.some((key) => changed.includes(key)))
        await this.assertNobodyReceived(id, tx);
      if (changed.includes('categoryId')) {
        await this.aid.offeredCategory(input.categoryId, tx);
        // The reasons were about aid of the other category
        await tx.distributionPerson.updateMany({
          where: { distributionId: id },
          data: { reason: null },
        });
      }
      await tx.distribution.update({
        where: { id },
        data: { ...input, date: fromDay(input.date) },
      });
      const only = (side: DistributionInput) =>
        Object.fromEntries(changed.map((key) => [key, side[key]]));
      await this.record(
        'distribution.updated',
        id,
        { before: only(before), after: only(input) },
        tx,
      );
    });
  }

  /** Ends it, calls it off while nobody has received, or opens it again after a mistake. */
  async setStatus(actor: Actor, id: string, status: DistributionStatus) {
    await this.prisma.$transaction(async (tx) => {
      const row = await this.lock(actor, id, 'UPDATE', tx);
      if (row.status === status) return;
      if (status === 'cancelled') await this.assertNobodyReceived(id, tx);
      await tx.distribution.update({ where: { id }, data: { status } });
      await this.record(STATUS_ACTION[status], id, {}, tx);
    });
  }

  async add(actor: Actor, id: string, indigentIds: string[]) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockOpen(actor, id, 'UPDATE', tx);
      const known = await tx.indigent.count({
        where: { id: { in: indigentIds } },
      });
      if (known !== indigentIds.length) throw AppError.notFound('Indigent');
      return this.insert(actor, id, indigentIds, tx);
    });
  }

  /** Active people only, unless the filters ask for another status. */
  async addMatching(actor: Actor, id: string, filters: Matching) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockOpen(actor, id, 'UPDATE', tx);
      const people = await tx.indigent.findMany({
        where: searchFilter(actor, {
          ...filters,
          status: filters.status ?? 'active',
        }),
        select: { id: true },
        take: MAX_LISTED + 1,
      });
      return this.insert(
        actor,
        id,
        people.map((one) => one.id),
        tx,
      );
    });
  }

  private async insert(actor: Actor, id: string, ids: string[], tx: Tx) {
    const { count: added } = await tx.distributionPerson.createMany({
      data: ids.map((indigentId) => ({
        distributionId: id,
        indigentId,
        addedById: actor.id,
      })),
      skipDuplicates: true,
    });
    const listed = await tx.distributionPerson.count({
      where: { distributionId: id },
    });
    if (listed > MAX_LISTED)
      throw refuse('Too many people', 'distributionFull');
    if (added)
      await this.record(
        'distribution.people_added',
        id,
        { after: { people: added } },
        tx,
      );
    /** "already": were on the list before */
    return { added, already: ids.length - added };
  }

  async remove(actor: Actor, id: string, indigentIds: string[]) {
    await this.prisma.$transaction(async (tx) => {
      await this.lockOpen(actor, id, 'UPDATE', tx);
      const where = { distributionId: id, indigentId: { in: indigentIds } };
      if (
        await tx.distributionPerson.count({ where: { ...where, ...RECEIVED } })
      )
        throw refuse('Already received', 'distributionReceived');
      const { count } = await tx.distributionPerson.deleteMany({ where });
      if (count)
        await this.record(
          'distribution.people_removed',
          id,
          { after: { people: count } },
          tx,
        );
    });
  }

  /** Decides before the day that these people get it although they recently received the same. */
  async giveReason(
    actor: Actor,
    id: string,
    indigentIds: string[],
    reason: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await this.lockOpen(actor, id, 'UPDATE', tx);
      const { count } = await tx.distributionPerson.updateMany({
        where: {
          distributionId: id,
          indigentId: { in: indigentIds },
          ...WAITING,
        },
        data: { reason },
      });
      if (count)
        await this.record(
          'distribution.reason_given',
          id,
          { after: { people: count, reason } },
          tx,
        );
    });
  }

  /** The people on the list, with what each received or why they are flagged. */
  async people(
    actor: Actor,
    id: string,
    { q, state, page, size }: PeopleList & { q: string },
  ) {
    const row = await this.own(actor, id);
    const where: Prisma.DistributionPersonWhereInput = {
      AND: await this.inState(actor, row, state),
      distributionId: id,
      indigent: matchesText(q),
    };
    const [total, items] = await Promise.all([
      this.prisma.distributionPerson.count({ where }),
      this.rows(actor, row, where, paging(page, size)),
    ]);
    return { total, pageSize: size, items };
  }

  async sheet(actor: Actor, id: string, { state }: Sheet) {
    const row = await this.own(actor, id);
    const where = {
      AND: await this.inState(actor, row, state),
      distributionId: id,
    };
    return {
      distribution: await this.get(actor, id),
      people: await this.rows(actor, row, where),
    };
  }

  /**
   * Marks someone as received and records their aid. The person's row stays
   * locked meanwhile, so two employees cannot both do it.
   */
  async receive(
    actor: Actor,
    id: string,
    indigentId: string,
    { reason, day = today() }: Receive,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Shared: many may be marked at once, but not while it is changed or ended
      const row = await this.lockOpen(actor, id, 'SHARE', tx);
      const {
        value,
        date: firstDay,
        stock: _,
        name: __,
        place: ___,
        ...details
      } = valuesOf(row);
      if (day < firstDay) throw refuse('Not started', 'distributionEarly');

      await tx.$queryRaw`
        SELECT 1 AS locked FROM distribution_people
        WHERE distribution_id = ${id}::uuid AND indigent_id = ${indigentId}::uuid
        FOR UPDATE`;
      const key = { distributionId: id, indigentId };
      const person = await tx.distributionPerson.findUnique({
        where: { distributionId_indigentId: key },
        select: { reason: true, aid: { select: { status: true } } },
      });
      if (!person) throw AppError.notFound('Person');
      if (person.aid?.status === 'active')
        throw refuse('Already received', 'distributionReceived');

      const [saved] = await this.aid.save(
        actor,
        {
          ...details,
          notes: null,
          value,
          aidDate: day,
          people: [{ indigentId, reason: reason || person.reason }],
        },
        row.category,
        id,
        tx,
      );
      await tx.distributionPerson.update({
        where: { distributionId_indigentId: key },
        data: { aidId: saved.id },
      });
      return { aidId: saved.id };
    });
  }

  private async rows(
    actor: Actor,
    distribution: Full,
    where: Prisma.DistributionPersonWhereInput,
    page?: { skip: number; take: number },
  ) {
    const rows = await this.prisma.distributionPerson.findMany({
      where,
      orderBy: [{ indigent: { searchName: 'asc' } }, { indigentId: 'asc' }],
      ...page,
      select: {
        reason: true,
        indigent: {
          select: {
            id: true,
            fullName: true,
            nationalId: true,
            status: true,
            isFlagged: true,
            district: { select: NAMED },
          },
        },
        aid: {
          select: { ...AID_ROW, recordedBy: { select: { fullName: true } } },
        },
      },
    });
    const items = rows.map(({ aid, ...row }) => {
      if (aid?.status !== 'active') return { ...row, received: null };
      const { recordedBy, ...given } = aid;
      return {
        ...row,
        received: {
          at: aid.createdAt,
          by: recordedBy.fullName,
          aid: toAid(given),
        },
      };
    });
    const recent = await this.recent(
      actor,
      distribution,
      items.filter((one) => !one.received).map((one) => one.indigent.id),
    );
    return items.map((one) => ({
      ...one,
      /** The same aid they recently received, while they wait */
      recent: recent.get(one.indigent.id) ?? [],
    }));
  }

  private async inState(
    actor: Actor,
    row: Full,
    state: Sheet['state'],
  ): Promise<Prisma.DistributionPersonWhereInput> {
    if (!state) return {};
    if (state === 'received') return RECEIVED;
    if (state === 'waiting') return WAITING;
    const waiting = await this.prisma.distributionPerson.findMany({
      where: { distributionId: row.id, ...WAITING },
      select: { indigentId: true },
    });
    const recent = await this.recent(
      actor,
      row,
      waiting.map((one) => one.indigentId),
    );
    return { indigentId: { in: [...recent.keys()] } };
  }

  /** What each of these people recently received of the same; nothing is left to decide once it has ended. */
  private async recent(actor: Actor, row: Full, ids: string[]) {
    // For whoever receives today, or on the first day while that is ahead
    const day = [toDay(row.date), today()].sort().at(-1)!;
    return this.aid.similar(
      actor,
      {
        ids: row.status === 'open' ? ids : [],
        categoryId: row.categoryId,
        aidDate: fromDay(day),
        days: row.category.duplicateWindowDays,
      },
      this.prisma,
    );
  }

  private async assertNobodyReceived(id: string, tx: Tx) {
    const received = await tx.distributionPerson.count({
      where: { distributionId: id, ...RECEIVED },
    });
    if (received) throw refuse('Someone has received', 'distributionStarted');
  }

  /** Another charity's is "not found", so ids tell nothing. */
  private async own(
    actor: Actor,
    id: string,
    db: Tx | PrismaService = this.prisma,
  ) {
    const row = await db.distribution.findFirst({
      where: { id, charityId: charityOf(actor) },
      include: FULL,
    });
    if (!row) throw AppError.notFound('Distribution');
    return row;
  }

  private async lock(
    actor: Actor,
    id: string,
    mode: 'UPDATE' | 'SHARE',
    tx: Tx,
  ) {
    await (mode === 'UPDATE'
      ? tx.$queryRaw`SELECT id FROM distributions WHERE id = ${id}::uuid FOR UPDATE`
      : tx.$queryRaw`SELECT id FROM distributions WHERE id = ${id}::uuid FOR SHARE`);
    return this.own(actor, id, tx);
  }

  private async lockOpen(...args: Parameters<DistributionsService['lock']>) {
    const row = await this.lock(...args);
    if (row.status !== 'open')
      throw refuse('It has ended', 'distributionEnded');
    return row;
  }

  private record(
    action: AuditAction,
    entityId: string,
    sides: { before?: object; after?: object },
    tx: Tx,
  ) {
    return this.audit.record(
      { action, entityType: 'distribution', entityId, ...sides },
      tx,
    );
  }
}

function charityOf({ charityId }: Actor) {
  if (!charityId) throw AppError.forbidden();
  return charityId;
}
