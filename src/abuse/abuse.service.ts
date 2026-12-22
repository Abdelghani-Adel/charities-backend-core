import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { type Actor, can } from '../auth/actor.js';
import { visibleReports } from '../auth/policies.js';
import { AppError } from '../common/errors/app-error.js';
import { PAGE_SIZE, paging } from '../common/paging.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { AbuseReportStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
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
      const report = await tx.abuseReport.findUnique({ where: { id } });
      if (!report) throw AppError.notFound('Report');
      // Only while pending, so two people cannot both decide it
      const { count } = await tx.abuseReport.updateMany({
        where: { id, status: 'pending' },
        data: {
          status,
          reviewNote: note ?? null,
          reviewedById: actor.id,
          reviewedAt: new Date(),
        },
      });
      if (!count)
        throw AppError.conflict('Report is not pending', { field: 'request' });
      await this.audit.record(
        {
          action: `abuse_report.${status}`,
          entityType: 'abuse_report',
          entityId: id,
          before: { status: 'pending' },
          after: { status, note },
        },
        tx,
      );
      if (status === 'rejected') return;
      const { indigentId } = report;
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
