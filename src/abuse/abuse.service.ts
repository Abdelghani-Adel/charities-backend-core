import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { type Actor, can } from '../auth/actor.js';
import { visibleReports } from '../auth/policies.js';
import { AppError } from '../common/errors/app-error.js';
import { dateRange, instantRange, type Period } from '../common/period.js';
import { PAGE_SIZE, paging } from '../common/paging.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { AbuseReportStatus } from '../generated/prisma/enums.js';
import {
  adminsWith,
  NotificationsService,
  senderAndOwners,
} from '../notifications/notifications.service.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import type { NewReport, ReportList } from './abuse.schemas.js';

const ROW = {
  id: true,
  type: true,
  description: true,
  incidentDate: true,
  status: true,
  reviewNote: true,
  createdAt: true,
  reviewedAt: true,
  indigent: { select: { id: true, fullName: true, nationalId: true } },
  charity: { select: { id: true, nameAr: true, nameEn: true } },
  submittedBy: { select: { fullName: true } },
} satisfies Prisma.AbuseReportSelect;
type Row = Prisma.AbuseReportGetPayload<{ select: typeof ROW }>;

type Counts = Record<AbuseReportStatus, number>;

/** Reports of abuse by charities, kept from other charities until confirmed (FR-E1 to FR-E3, BR-5). */
@Injectable()
export class AbuseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async submit(actor: Actor, input: NewReport) {
    const { charityId } = actor;
    if (!charityId) throw AppError.forbidden();
    const { indigentId, type, incidentDate } = input;
    return this.prisma.$transaction(async (tx) => {
      // Locks the person, so sending twice at once cannot pass the check below
      const [person] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM indigents WHERE id = ${indigentId}::uuid FOR UPDATE`;
      if (!person) throw AppError.notFound('Indigent');
      const waiting = await tx.abuseReport.findFirst({
        where: { indigentId, charityId, type, status: 'pending' },
      });
      if (waiting)
        throw AppError.conflict('The same report is under review', {
          field: 'abuseReport',
        });
      const { id } = await tx.abuseReport.create({
        data: {
          ...input,
          incidentDate: incidentDate && new Date(`${incidentDate}T00:00:00Z`),
          charityId,
          submittedById: actor.id,
        },
      });
      await this.audit.record(
        {
          action: 'abuse_report.submitted',
          entityType: 'abuse_report',
          entityId: id,
          after: input,
        },
        tx,
      );
      await this.notifications.send(
        actor,
        'report_submitted',
        id,
        adminsWith('abuse_moderate'),
        tx,
      );
      return { id };
    });
  }

  async list(
    actor: Actor,
    { from, indigentId, type, status, page }: ReportList,
  ) {
    if (from === 'own' && !actor.charityId) throw AppError.forbidden();
    const scope: Prisma.AbuseReportWhereInput = {
      AND: visibleReports(actor),
      charityId: from === 'own' ? actor.charityId! : undefined,
      indigentId,
      type,
    };
    const queue = status === 'pending' && can(actor, 'abuse.moderate');
    const [counts, rows] = await Promise.all([
      this.count(scope),
      this.prisma.abuseReport.findMany({
        where: { ...scope, status },
        // The moderators' queue starts with whoever has waited longest
        orderBy: [
          status === 'confirmed'
            ? { reviewedAt: 'desc' }
            : { createdAt: queue ? 'asc' : 'desc' },
          { id: 'asc' },
        ],
        ...paging(page),
        select: ROW,
      }),
    ]);
    return {
      counts,
      total: status
        ? counts[status]
        : Object.values(counts).reduce((a, b) => a + b, 0),
      pageSize: PAGE_SIZE,
      items: rows.map((row) => toItem(actor, row)),
    };
  }

  /** One report for its reviewer, with how many others the person has. */
  async get(actor: Actor, id: string) {
    const row = await this.prisma.abuseReport.findFirst({
      where: { id, AND: visibleReports(actor) },
      select: ROW,
    });
    if (!row) throw AppError.notFound('Report');
    const others = await this.count({
      AND: visibleReports(actor),
      indigentId: row.indigent.id,
      id: { not: id },
    });
    return { ...toItem(actor, row), others };
  }

  /** Confirming shows the report to every charity and flags the person (FR-E3). */
  async decide(
    actor: Actor,
    id: string,
    status: 'confirmed' | 'rejected',
    note: string | null | undefined,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const indigentId = await this.move(
        actor,
        id,
        { from: 'pending', to: status, note, action: status },
        tx,
      );
      if (status === 'rejected') return;
      const flagged = await tx.indigent.updateMany({
        where: { id: indigentId, isFlagged: false },
        data: { isFlagged: true },
      });
      if (!flagged.count) return;
      await this.audit.record(
        {
          action: 'indigent.flagged',
          entityType: 'indigent',
          entityId: indigentId,
          before: { isFlagged: false },
          after: { isFlagged: true, abuseReportId: id },
        },
        tx,
      );
    });
  }

  /** Undoes a confirmation. The flag goes too, unless another confirmed report is left. */
  async withdraw(actor: Actor, id: string, note: string) {
    await this.prisma.$transaction(async (tx) => {
      const indigentId = await this.move(
        actor,
        id,
        { from: 'confirmed', to: 'rejected', note, action: 'withdrawn' },
        tx,
      );
      // An accusation that did not hold must not stay in anyone's notifications
      await this.notifications.takeBack('report_confirmed', id, tx);
      const left = await tx.abuseReport.count({
        where: { indigentId, status: 'confirmed' },
      });
      // The note stays with the report, which is no longer for everyone
      if (!left) await this.unflag(indigentId, { abuseReportId: id }, tx);
    });
  }

  /** Takes the flag off, for example after good behaviour (FR-E4). The reports stay as they are. */
  async clearFlag(indigentId: string, reason: string) {
    await this.prisma.$transaction(async (tx) => {
      if (await this.unflag(indigentId, { reason }, tx)) return;
      if (!(await tx.indigent.count({ where: { id: indigentId } })))
        throw AppError.notFound('Indigent');
      throw AppError.conflict('Not flagged', { field: 'flag' });
    });
  }

  /** The person's confirmed reports for their printed file, by when it happened or else was reported. */
  async confirmedOn(actor: Actor, indigentId: string, { from, to }: Period) {
    const rows = await this.prisma.abuseReport.findMany({
      where: {
        indigentId,
        status: 'confirmed',
        OR: [
          { incidentDate: dateRange({ from, to }) ?? { not: null } },
          { incidentDate: null, createdAt: instantRange({ from, to }) },
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      select: ROW,
    });
    return rows.map((row) => toItem(actor, row));
  }

  /** Changes a report's status once, and returns the person, locked so that the flag stays right. */
  private async move(
    actor: Actor,
    id: string,
    step: {
      from: AbuseReportStatus;
      to: 'confirmed' | 'rejected';
      note: string | null | undefined;
      action: 'confirmed' | 'rejected' | 'withdrawn';
    },
    tx: Tx,
  ) {
    const report = await tx.abuseReport.findUnique({ where: { id } });
    if (!report) throw AppError.notFound('Report');
    const { indigentId } = report;
    await tx.$queryRaw`SELECT id FROM indigents WHERE id = ${indigentId}::uuid FOR UPDATE`;
    // Only from the expected status, so two people cannot both decide it
    const { count } = await tx.abuseReport.updateMany({
      where: { id, status: step.from },
      data: {
        status: step.to,
        reviewNote: step.note ?? null,
        reviewedById: actor.id,
        reviewedAt: new Date(),
      },
    });
    if (!count)
      throw AppError.conflict(`Report is not ${step.from}`, {
        field: 'request',
      });
    await this.audit.record(
      {
        action: `abuse_report.${step.action}`,
        entityType: 'abuse_report',
        entityId: id,
        before: { status: step.from },
        after: { status: step.to, note: step.note },
      },
      tx,
    );
    await this.notifications.settle(id, tx);
    const sender = senderAndOwners(report);
    await this.notifications.send(
      actor,
      `report_${step.action}`,
      id,
      // Charities that help the person need to know as well
      step.action === 'confirmed'
        ? {
            OR: [
              sender,
              { charity: { aid: { some: { indigentId, status: 'active' } } } },
            ],
          }
        : sender,
      tx,
    );
    return indigentId;
  }

  private async unflag(indigentId: string, why: object, tx: Tx) {
    const { count } = await tx.indigent.updateMany({
      where: { id: indigentId, isFlagged: true },
      data: { isFlagged: false },
    });
    if (count)
      await this.audit.record(
        {
          action: 'indigent.unflagged',
          entityType: 'indigent',
          entityId: indigentId,
          before: { isFlagged: true },
          after: { isFlagged: false, ...why },
        },
        tx,
      );
    return count > 0;
  }

  private async count(where: Prisma.AbuseReportWhereInput): Promise<Counts> {
    const groups = await this.prisma.abuseReport.groupBy({
      by: ['status'],
      where,
      _count: true,
    });
    const counts: Counts = { pending: 0, confirmed: 0, rejected: 0 };
    for (const group of groups) counts[group.status] = group._count;
    return counts;
  }
}

/** Who wrote it and the reviewer's note are for the reporting charity and moderators. */
function toItem(actor: Actor, { submittedBy, reviewNote, ...row }: Row) {
  const inside =
    can(actor, 'abuse.moderate') || row.charity.id === actor.charityId;
  return {
    ...row,
    incidentDate: row.incidentDate?.toISOString().slice(0, 10) ?? null,
    submittedBy: inside ? submittedBy.fullName : null,
    reviewNote: inside ? reviewNote : null,
  };
}
