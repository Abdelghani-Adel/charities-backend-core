import { Injectable } from '@nestjs/common';
import { type Actor, can, isCharityRole } from '../auth/actor.js';
import { visibleReports, visibleRequests } from '../auth/policies.js';
import { AppError } from '../common/errors/app-error.js';
import { paging } from '../common/paging.js';
import type { Prisma } from '../generated/prisma/client.js';
import type {
  AbuseReportStatus,
  AdminPermissionKey,
  IndigentRequestStatus,
  IndigentRequestType,
} from '../generated/prisma/enums.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import type { NotificationList } from './notifications.schemas.js';

/** What each kind of news is about. A new one also needs a text in the web app (`notifications.text`). */
const ENTITY = {
  request_submitted: 'indigent_request',
  request_resubmitted: 'indigent_request',
  request_approved: 'indigent_request',
  request_rejected: 'indigent_request',
  request_returned: 'indigent_request',
  report_submitted: 'abuse_report',
  report_confirmed: 'abuse_report',
  report_rejected: 'abuse_report',
  /** A confirmation was undone */
  report_withdrawn: 'abuse_report',
  case_opened: 'fundraising_case',
  case_funded: 'fundraising_case',
} as const;
export type NotificationType = keyof typeof ENTITY;

/** What waits for an admin to decide. */
const WORK: NotificationType[] = [
  'request_submitted',
  'request_resubmitted',
  'report_submitted',
];

/** The status that a decision left behind, for as long as nothing else was decided. */
const DECIDED: Partial<
  Record<NotificationType, IndigentRequestStatus | AbuseReportStatus>
> = {
  request_approved: 'approved',
  request_rejected: 'rejected',
  request_returned: 'changes_requested',
  report_confirmed: 'confirmed',
  report_rejected: 'rejected',
  report_withdrawn: 'rejected',
};

/** What a notification is about, as the reader may see it. */
interface Subject {
  /** The person's name, or the title of a case */
  name: string;
  indigentId: string | null;
  requestType: IndigentRequestType | null;
  /** About something the reader's own charity sent */
  own: boolean;
  charity: { nameAr: string; nameEn: string | null } | null;
  status: string;
  note: string | null;
}

const CHARITY = { select: { nameAr: true, nameEn: true } } as const;

/** Whoever sent something, and the owners of their charity. */
export const senderAndOwners = (row: {
  submittedById: string;
  charityId: string | null;
}): Prisma.UserWhereInput => ({
  OR: [
    { id: row.submittedById },
    ...(row.charityId ? [ownersOf(row.charityId)] : []),
  ],
});

export const ownersOf = (charityId: string) =>
  ({ charityId, role: 'charity_owner' }) satisfies Prisma.UserWhereInput;

/** The super admin, and the admins who hold all of the given permissions. */
export const adminsWith = (
  ...grants: AdminPermissionKey[]
): Prisma.UserWhereInput => ({
  OR: [
    { role: 'super_admin' },
    {
      role: 'admin',
      AND: grants.map((permission) => ({
        permissions: { some: { permission } },
      })),
    },
  ],
});

/** News for charity users and admins, shown in the web app only (FR-H3). */
@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Inside the change's own transaction, so that neither is saved without the other. */
  async send(
    actor: Actor,
    type: NotificationType,
    entityId: string,
    to: Prisma.UserWhereInput,
    tx: Tx,
  ) {
    const users = await tx.user.findMany({
      where: {
        AND: to,
        isActive: true,
        // Nobody needs news of what they just did
        id: { not: actor.id },
      },
      select: { id: true },
    });
    await tx.notification.createMany({
      data: users.map(({ id }) => ({
        userId: id,
        type,
        entityType: ENTITY[type],
        entityId,
      })),
    });
  }

  /** For news that turned out wrong and must not stay with those who got it. */
  async takeBack(type: NotificationType, entityId: string, tx: Tx) {
    await tx.notification.deleteMany({
      where: { type, entityType: ENTITY[type], entityId },
    });
  }

  /**
   * For work that someone has done: it is no longer news to the others who
   * could have. They keep it, as read.
   */
  async settle(entityId: string, tx: Tx) {
    await tx.notification.updateMany({
      where: { entityId, type: { in: WORK }, isRead: false },
      data: { isRead: true },
    });
  }

  /** The number on the bell. */
  count(actor: Actor) {
    return this.prisma.notification.count({
      where: { userId: actor.id, isRead: false },
    });
  }

  async list(actor: Actor, { status, page, size }: NotificationList) {
    const mine = { userId: actor.id };
    const [all, unread, rows] = await Promise.all([
      this.prisma.notification.count({ where: mine }),
      this.prisma.notification.count({ where: { ...mine, isRead: false } }),
      this.prisma.notification.findMany({
        where: { ...mine, isRead: status && status === 'read' },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...paging(page, size),
        omit: { userId: true, entityType: true },
      }),
    ]);
    const counts = { unread, read: all - unread };
    const subjects = await this.subjects(actor, rows);
    return {
      counts,
      total: status ? counts[status] : all,
      pageSize: size,
      items: rows.map((row) => {
        const found = subjects.get(row.entityId);
        if (!found) return { ...row, subject: null };
        const { status: now, note, ...subject } = found;
        // A later decision on the same thing has a note of its own
        const current = DECIDED[row.type as NotificationType] === now;
        return { ...row, subject: { ...subject, note: current ? note : null } };
      }),
    };
  }

  async markRead(actor: Actor, id: string) {
    const { count } = await this.prisma.notification.updateMany({
      where: { id, userId: actor.id },
      data: { isRead: true },
    });
    if (!count) throw AppError.notFound('Notification');
  }

  async markAllRead(actor: Actor) {
    await this.prisma.notification.updateMany({
      where: { userId: actor.id, isRead: false },
      data: { isRead: true },
    });
  }

  /** Read when shown, under the same rules as the screens, so nothing outlives the right to see it. */
  private async subjects(
    actor: Actor,
    rows: { type: string; entityId: string }[],
  ) {
    // All of it is about people of the registry
    if (!can(actor, 'indigents.search')) return new Map<string, Subject>();
    const ids = (entity: (typeof ENTITY)[NotificationType]) => ({
      in: rows
        .filter((row) => ENTITY[row.type as NotificationType] === entity)
        .map((row) => row.entityId),
    });
    // An admin may have lost the permission since
    const reviews = isCharityRole(actor.role) || can(actor, 'indigents.review');
    const [requests, reports, cases] = await Promise.all([
      this.prisma.indigentRequest.findMany({
        where: {
          AND: visibleRequests(actor),
          id: reviews ? ids('indigent_request') : { in: [] },
        },
        select: {
          id: true,
          type: true,
          status: true,
          reviewNote: true,
          payload: true,
          charityId: true,
          charity: CHARITY,
          indigent: { select: { id: true, fullName: true } },
        },
      }),
      this.prisma.abuseReport.findMany({
        where: { AND: visibleReports(actor), id: ids('abuse_report') },
        select: {
          id: true,
          status: true,
          reviewNote: true,
          charityId: true,
          charity: CHARITY,
          indigent: { select: { id: true, fullName: true } },
        },
      }),
      this.prisma.fundraisingCase.findMany({
        where: { id: ids('fundraising_case') },
        select: {
          id: true,
          title: true,
          status: true,
          charityId: true,
          indigentId: true,
          charity: CHARITY,
        },
      }),
    ]);
    const found = new Map<string, Subject>();
    for (const row of requests)
      found.set(row.id, {
        name:
          row.type === 'add'
            ? (row.payload as { fullName: string }).fullName
            : (row.indigent?.fullName ?? ''),
        indigentId: row.indigent?.id ?? null,
        requestType: row.type,
        own: row.charityId === actor.charityId,
        charity: row.charity,
        status: row.status,
        note: row.reviewNote,
      });
    for (const row of reports) {
      const own = row.charityId === actor.charityId;
      found.set(row.id, {
        name: row.indigent.fullName,
        indigentId: row.indigent.id,
        requestType: null,
        own,
        charity: row.charity,
        status: row.status,
        // The reviewer writes to the charity that reported
        note: own ? row.reviewNote : null,
      });
    }
    for (const row of cases)
      found.set(row.id, {
        name: row.title,
        indigentId: row.indigentId,
        requestType: null,
        own: row.charityId === actor.charityId,
        charity: row.charity,
        status: row.status,
        note: null,
      });
    return found;
  }
}
