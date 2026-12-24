import { HttpStatus, Injectable } from '@nestjs/common';
import type { AuditAction } from '../audit/audit.actions.js';
import { AuditService } from '../audit/audit.service.js';
import { type Actor, isCharityRole } from '../auth/actor.js';
import { AppError, ErrorCode } from '../common/errors/app-error.js';
import { today } from '../common/fields.js';
import { type PageQuery, paging } from '../common/paging.js';
import { instantRange, type Period } from '../common/period.js';
import { Prisma } from '../generated/prisma/client.js';
import type { FundraisingCaseStatus } from '../generated/prisma/enums.js';
import {
  adminsWith,
  NotificationsService,
  ownersOf,
} from '../notifications/notifications.service.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import type {
  CaseInput,
  CaseList,
  Closing,
  NewCase,
  NewContribution,
} from './fundraising.schemas.js';

const NAMED = { id: true, nameAr: true, nameEn: true } as const;

const ROW = {
  id: true,
  title: true,
  caseType: true,
  status: true,
  targetAmount: true,
  deadline: true,
  createdAt: true,
  charity: { select: NAMED },
  indigent: { select: { id: true, fullName: true, nationalId: true } },
} satisfies Prisma.FundraisingCaseSelect;
type Row = Prisma.FundraisingCaseGetPayload<{ select: typeof ROW }>;

/** Cancelled contributions stay in the list but count in no total (BR-6). */
const COUNTED = { cancelledAt: null } satisfies Prisma.ContributionWhereInput;

const toDate = (day: string) => new Date(`${day}T00:00:00Z`);
const toDay = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Cases that need more money than one charity gives, seen by all of them
 * (FR-F1 to FR-F5). Only amounts are kept: no money passes through the platform.
 */
@Injectable()
export class FundraisingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async create(actor: Actor, input: NewCase) {
    const { charityId } = actor;
    if (!charityId) throw AppError.forbidden();
    checkDeadline(input.deadline);
    return this.prisma.$transaction(async (tx) => {
      if (!(await tx.indigent.count({ where: { id: input.indigentId } })))
        throw AppError.notFound('Indigent');
      const { id } = await tx.fundraisingCase.create({
        data: {
          ...input,
          deadline: input.deadline && toDate(input.deadline),
          charityId,
          createdById: actor.id,
        },
      });
      await this.record('created', id, { after: input }, tx);
      await this.notifications.send(
        actor,
        'case_opened',
        id,
        { OR: [{ charityId: { not: charityId } }, adminsWith()] },
        tx,
      );
      return { id };
    });
  }

  async list(
    actor: Actor,
    { from, indigentId, type, status, page, size }: CaseList,
  ) {
    if (from === 'own' && !actor.charityId) throw AppError.forbidden();
    const scope: Prisma.FundraisingCaseWhereInput = {
      charityId: from === 'own' ? actor.charityId! : undefined,
      indigentId,
      caseType: type,
    };
    const [groups, rows] = await Promise.all([
      this.prisma.fundraisingCase.groupBy({
        by: ['status'],
        where: scope,
        _count: true,
      }),
      this.prisma.fundraisingCase.findMany({
        where: { ...scope, status },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...paging(page, size),
        select: ROW,
      }),
    ]);
    const counts: Record<FundraisingCaseStatus, number> = {
      open: 0,
      funded: 0,
      closed: 0,
      cancelled: 0,
    };
    for (const group of groups) counts[group.status] = group._count;
    return {
      counts,
      total: status
        ? counts[status]
        : Object.values(counts).reduce((a, b) => a + b, 0),
      pageSize: size,
      items: await this.withRaised(rows),
    };
  }

  async get(id: string) {
    const row = await this.prisma.fundraisingCase.findUnique({
      where: { id },
      select: { ...ROW, description: true, outcomeNote: true },
    });
    if (!row) throw AppError.notFound('Case');
    const [item] = await this.withRaised([row]);
    return item;
  }

  /** A person's cases for their printed file, by when they were opened. */
  async ofPerson(indigentId: string, period: Period) {
    const rows = await this.prisma.fundraisingCase.findMany({
      where: {
        indigentId,
        status: { not: 'cancelled' },
        createdAt: instantRange(period),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      select: ROW,
    });
    return this.withRaised(rows);
  }

  async update(actor: Actor, id: string, input: CaseInput) {
    await this.prisma.$transaction(async (tx) => {
      const row = await this.lockRunning(id, tx);
      if (row.charityId !== actor.charityId) throw AppError.forbidden();
      const before = {
        title: row.title,
        caseType: row.caseType,
        targetAmount: row.targetAmount.toNumber(),
        deadline: row.deadline && toDay(row.deadline),
        description: row.description,
      };
      if (input.deadline !== before.deadline) checkDeadline(input.deadline);
      const changed = (Object.keys(before) as (keyof CaseInput)[]).filter(
        (key) => before[key] !== input[key],
      );
      if (!changed.length) return;
      await tx.fundraisingCase.update({
        where: { id },
        data: { ...input, deadline: input.deadline && toDate(input.deadline) },
      });
      // Another target may be reached already, or no longer
      const status = await this.refreshStatus(actor, id, tx);
      const only = (side: object) =>
        Object.fromEntries(
          Object.entries(side).filter(([key]) =>
            changed.includes(key as keyof CaseInput),
          ),
        );
      await this.record(
        'updated',
        id,
        {
          before: { ...only(before), ...status.before },
          after: { ...only(input), ...status.after },
        },
        tx,
      );
    });
  }

  /** Ends a case for good, funded or not. */
  async close(actor: Actor, id: string, { outcome, note }: Closing) {
    await this.prisma.$transaction(async (tx) => {
      const row = await this.lockRunning(id, tx);
      if (row.charityId !== actor.charityId) throw AppError.forbidden();
      await tx.fundraisingCase.update({
        where: { id },
        data: { status: outcome, outcomeNote: note },
      });
      await this.record(
        outcome,
        id,
        {
          before: { status: row.status },
          after: { status: outcome, outcomeNote: note },
        },
        tx,
      );
    });
  }

  async contributions(actor: Actor, caseId: string, { page, size }: PageQuery) {
    const where = { caseId };
    const [found, total, rows] = await Promise.all([
      this.prisma.fundraisingCase.count({ where: { id: caseId } }),
      this.prisma.contribution.count({ where }),
      this.prisma.contribution.findMany({
        where,
        orderBy: [
          { contributionDate: 'desc' },
          { createdAt: 'desc' },
          { id: 'asc' },
        ],
        ...paging(page, size),
        select: {
          id: true,
          amount: true,
          contributionDate: true,
          sourceName: true,
          notes: true,
          cancelledAt: true,
          cancelReason: true,
          charity: { select: NAMED },
          recordedBy: {
            select: {
              fullName: true,
              charityId: true,
              charity: { select: NAMED },
            },
          },
        },
      }),
    ]);
    if (!found) throw AppError.notFound('Case');
    return {
      total,
      pageSize: size,
      items: rows.map(({ recordedBy, cancelReason, ...row }) => {
        const own = recordedBy.charityId === actor.charityId;
        // As with aid: other charities see which charity, not who or why
        const inside = own || !isCharityRole(actor.role);
        return {
          ...row,
          amount: row.amount.toNumber(),
          contributionDate: toDay(row.contributionDate),
          /** Recorded by the reader's side, which may cancel it */
          own,
          recordedBy: inside ? recordedBy.fullName : null,
          /** Null when an admin recorded it */
          recordedByCharity: recordedBy.charity,
          cancelReason: inside ? cancelReason : null,
        };
      }),
    };
  }

  /** More than the target is fine: costs grow, and what is left is explained on closing. */
  async contribute(actor: Actor, caseId: string, input: NewContribution) {
    const { source, sourceName, notes, ...money } = input;
    const charityId = source === 'charity' ? actor.charityId : null;
    if (source === 'charity' && !charityId) throw AppError.forbidden();
    return this.prisma.$transaction(async (tx) => {
      await this.lockRunning(caseId, tx);
      const values = {
        charityId,
        sourceName: source === 'donor' ? sourceName : null,
        notes,
      };
      const { id } = await tx.contribution.create({
        data: {
          ...values,
          amount: money.amount,
          contributionDate: toDate(money.contributionDate),
          caseId,
          recordedById: actor.id,
        },
      });
      const status = await this.refreshStatus(actor, caseId, tx);
      await this.audit.record(
        {
          action: 'contribution.recorded',
          entityType: 'contribution',
          entityId: id,
          before: status.before,
          after: { ...money, ...values, ...status.after },
        },
        tx,
      );
      return { id };
    });
  }

  /** For one recorded by mistake, by the side that recorded it and while the case runs. */
  async cancelContribution(
    actor: Actor,
    caseId: string,
    id: string,
    reason: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await this.lockRunning(caseId, tx);
      const row = await tx.contribution.findFirst({
        where: { id, caseId },
        select: {
          cancelledAt: true,
          recordedBy: { select: { charityId: true } },
        },
      });
      if (!row) throw AppError.notFound('Contribution');
      if (row.recordedBy.charityId !== actor.charityId)
        throw AppError.forbidden();
      if (row.cancelledAt)
        throw AppError.conflict('Already cancelled', { field: 'contribution' });
      await tx.contribution.update({
        where: { id },
        data: { cancelledAt: new Date(), cancelReason: reason },
      });
      const status = await this.refreshStatus(actor, caseId, tx);
      await this.audit.record(
        {
          action: 'contribution.cancelled',
          entityType: 'contribution',
          entityId: id,
          before: status.before,
          after: { cancelReason: reason, ...status.after },
        },
        tx,
      );
    });
  }

  /** The case, locked so that its total and status stay right, unless it has ended. */
  private async lockRunning(id: string, tx: Tx) {
    await tx.$queryRaw`SELECT id FROM fundraising_cases WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.fundraisingCase.findUnique({ where: { id } });
    if (!row) throw AppError.notFound('Case');
    if (row.status !== 'open' && row.status !== 'funded')
      throw AppError.conflict('The case has ended', {
        field: 'fundraisingCase',
      });
    return row;
  }

  /** Funded once the contributions reach the target, open below it. Returns the change, if any. */
  private async refreshStatus(actor: Actor, id: string, tx: Tx) {
    const row = await tx.fundraisingCase.findUniqueOrThrow({
      where: { id },
      select: { status: true, targetAmount: true, charityId: true },
    });
    const { _sum } = await tx.contribution.aggregate({
      where: { caseId: id, ...COUNTED },
      _sum: { amount: true },
    });
    const status = _sum.amount?.gte(row.targetAmount) ? 'funded' : 'open';
    if (status === row.status) return {};
    await tx.fundraisingCase.update({ where: { id }, data: { status } });
    if (status === 'funded')
      await this.notifications.send(
        actor,
        'case_funded',
        id,
        { OR: [ownersOf(row.charityId), adminsWith()] },
        tx,
      );
    return { before: { status: row.status }, after: { status } };
  }

  /** Rows as the API sends them, each with the sum of its contributions. */
  private async withRaised<T extends Row>(rows: T[]) {
    const sums = await this.prisma.contribution.groupBy({
      by: ['caseId'],
      where: { caseId: { in: rows.map((row) => row.id) }, ...COUNTED },
      _sum: { amount: true },
    });
    const raised = new Map(
      sums.map(({ caseId, _sum }) => [caseId, _sum.amount?.toNumber() ?? 0]),
    );
    return rows.map((row) => ({
      ...row,
      targetAmount: row.targetAmount.toNumber(),
      deadline: row.deadline && toDay(row.deadline),
      raised: raised.get(row.id) ?? 0,
    }));
  }

  private record(
    verb: 'created' | 'updated' | 'closed' | 'cancelled',
    entityId: string,
    sides: { before?: object; after: object },
    tx: Tx,
  ) {
    const action: AuditAction = `fundraising_case.${verb}`;
    return this.audit.record(
      { action, entityType: 'fundraising_case', entityId, ...sides },
      tx,
    );
  }
}

function checkDeadline(deadline: string | null) {
  if (deadline && deadline < today())
    throw new AppError(
      ErrorCode.VALIDATION_FAILED,
      HttpStatus.BAD_REQUEST,
      'The deadline has passed',
    );
}
