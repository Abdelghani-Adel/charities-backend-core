import { Injectable } from '@nestjs/common';
import { type Actor, can } from '../auth/actor.js';
import { visibleAid, visibleReports } from '../auth/policies.js';
import { paging } from '../common/paging.js';
import { instantRange } from '../common/period.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AUDIT_ACTIONS } from './audit.actions.js';
import type { AuditQuery } from './audit.controller.js';

const NAMED = { id: true, nameAr: true, nameEn: true } as const;
const PERSON = { select: { id: true, fullName: true } } as const;

const ROW = {
  id: true,
  createdAt: true,
  action: true,
  entityType: true,
  entityId: true,
  before: true,
  after: true,
  actor: {
    select: {
      id: true,
      fullName: true,
      role: true,
      charity: { select: NAMED },
    },
  },
} satisfies Prisma.AuditLogSelect;
type Row = Prisma.AuditLogGetPayload<{ select: typeof ROW }>;

type Values = Record<string, unknown>;
export interface Named {
  nameAr: string;
  nameEn: string | null;
}
/** What an entry is about */
export interface Subject extends Named {
  /** Set when it is about a registered person, to open their file */
  indigentId?: string;
  /** Set when it is about a fundraising case, to open it */
  caseId?: string;
}

/** Stored for tracing; the subject and the actor already say it in words. */
const TRACE_ONLY = new Set([
  'indigentId',
  'aidId',
  'abuseReportId',
  'batchId',
  'recordedById',
]);

/** No longer kept. Old entries cannot be changed, so these are left out here. */
const REMOVED = new Set(['consentGiven', 'healthConditions', 'monthlyIncome']);

/** Fields that hold ids of named things. */
const REFERENCES = ['categoryId', 'districtId', 'typeIds', 'charityId'];

/** Reads the audit log, with names in place of ids (FR-H1). */
@Injectable()
export class AuditLogService {
  constructor(private readonly prisma: PrismaService) {}

  users() {
    return this.prisma.user.findMany({
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
      select: { id: true, fullName: true, charity: { select: NAMED } },
    });
  }

  async list(
    actor: Actor,
    { group, actorId, page, size, ...period }: AuditQuery,
  ) {
    const where: Prisma.AuditLogWhereInput = {
      action: group
        ? { in: [...AUDIT_ACTIONS[group]] }
        : { notIn: [...AUDIT_ACTIONS.sign_in] },
      actorId,
      createdAt: instantRange(period),
    };
    const [total, rows] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: { id: 'desc' },
        ...paging(page, size),
        select: ROW,
      }),
    ]);
    const entries = rows.map((row) => ({ row, ...sidesOf(row) }));
    const [subjects, names] = await Promise.all([
      this.subjects(actor, rows),
      this.names(entries.flatMap(({ before, after }) => [before, after])),
    ]);
    return {
      total,
      pageSize: size,
      items: entries.map(({ row, before, after }) => {
        const { id, createdAt, action, entityType } = row;
        const subject = subjects(row);
        // Who did what and when stays; what it was about does not
        const hidden = subject === 'hidden';
        return {
          id: id.toString(),
          createdAt,
          action,
          entityType,
          actor: row.actor,
          hidden,
          subject: hidden ? null : subject,
          changes: hidden ? [] : changesOf(before, after, names),
        };
      }),
    };
  }

  /**
   * What each entry is about. "hidden" where the reader may not know it: private
   * aid (BR-3) and unconfirmed reports (BR-5) have their own permissions, and so
   * do requests; holding audit.view gives none of them.
   */
  private async subjects(actor: Actor, rows: Row[]) {
    const idsOf = (...types: string[]) => ({
      in: rows.flatMap((row) =>
        row.entityId && types.includes(row.entityType) ? [row.entityId] : [],
      ),
    });
    const [
      indigents,
      aid,
      requests,
      reports,
      users,
      cases,
      contributions,
      distributions,
      ...named
    ] = await Promise.all([
      this.prisma.indigent.findMany({
        where: { id: idsOf('indigent') },
        ...PERSON,
      }),
      this.prisma.aid.findMany({
        where: { id: idsOf('aid'), AND: visibleAid(actor) },
        select: { id: true, indigent: PERSON },
      }),
      can(actor, 'indigents.review')
        ? this.prisma.indigentRequest.findMany({
            where: {
              id: idsOf('indigent_request', 'aid_request'),
              OR: [{ aidId: null }, { aid: visibleAid(actor) }],
            },
            select: { id: true, indigent: PERSON, payload: true },
          })
        : [],
      this.prisma.abuseReport.findMany({
        where: { id: idsOf('abuse_report'), AND: visibleReports(actor) },
        select: { id: true, indigent: PERSON },
      }),
      this.prisma.user.findMany({ where: { id: idsOf('user') }, ...PERSON }),
      this.prisma.fundraisingCase.findMany({
        where: { id: idsOf('fundraising_case') },
        select: { id: true, title: true },
      }),
      this.prisma.contribution.findMany({
        where: { id: idsOf('contribution') },
        select: { id: true, case: { select: { id: true, title: true } } },
      }),
      // One of private aid says as much as the aid itself
      this.prisma.distribution.findMany({
        where: {
          id: idsOf('distribution'),
          visibility: can(actor, 'reports.view_all') ? undefined : 'public',
        },
        select: { id: true, name: true },
      }),
      this.prisma.charity.findMany({
        where: { id: idsOf('charity') },
        select: NAMED,
      }),
      this.prisma.district.findMany({
        where: { id: idsOf('district') },
        select: NAMED,
      }),
      this.prisma.indigentType.findMany({
        where: { id: idsOf('indigent_type') },
        select: NAMED,
      }),
      this.prisma.aidCategory.findMany({
        where: { id: idsOf('aid_category') },
        select: NAMED,
      }),
    ]);

    const plain = (name: string): Subject => ({ nameAr: name, nameEn: null });
    const person = (one: { id: string; fullName: string }): Subject => ({
      ...plain(one.fullName),
      indigentId: one.id,
    });
    const byId = new Map<string, Subject | null>();
    for (const one of indigents) byId.set(one.id, person(one));
    for (const one of [...aid, ...reports])
      byId.set(one.id, person(one.indigent));
    for (const { id, indigent, payload } of requests) {
      const { fullName } = payload as { fullName?: string };
      byId.set(
        id,
        indigent ? person(indigent) : fullName ? plain(fullName) : null,
      );
    }
    for (const { id, title } of cases)
      byId.set(id, { ...plain(title), caseId: id });
    for (const { id, case: one } of contributions)
      byId.set(id, { ...plain(one.title), caseId: one.id });
    for (const { id, name } of distributions) byId.set(id, plain(name));
    for (const one of users) byId.set(one.id, plain(one.fullName));
    for (const { id, ...names } of named.flat()) byId.set(id, names);

    const guarded = [
      'aid',
      'aid_request',
      'indigent_request',
      'abuse_report',
      'distribution',
    ];
    return ({ entityType, entityId }: Row) => {
      const found = entityId ? byId.get(entityId) : null;
      if (found === undefined && guarded.includes(entityType))
        return 'hidden' as const;
      return found ?? null;
    };
  }

  /** The names behind the ids inside the values. */
  private async names(sides: Values[]) {
    const ids = (field: string) => ({
      in: [
        ...new Set(sides.flatMap((side) => (side[field] ?? []) as string[])),
      ],
    });
    const found = await Promise.all([
      this.prisma.aidCategory.findMany({
        where: { id: ids('categoryId') },
        select: NAMED,
      }),
      this.prisma.district.findMany({
        where: { id: ids('districtId') },
        select: NAMED,
      }),
      this.prisma.indigentType.findMany({
        where: { id: ids('typeIds') },
        select: NAMED,
      }),
      this.prisma.charity.findMany({
        where: { id: ids('charityId') },
        select: NAMED,
      }),
    ]);
    return new Map(
      found.flat().map(({ id, ...names }) => [id, names] as [string, Named]),
    );
  }
}

/** Requests to change something keep both sides, and the reason, in "after". */
function sidesOf({ before, after }: Row): { before: Values; after: Values } {
  const now = (after ?? {}) as Values;
  if (now.after && typeof now.after === 'object')
    return {
      before: (now.before ?? {}) as Values,
      after: { ...(now.after as Values), reason: now.reason },
    };
  return { before: (before ?? {}) as Values, after: now };
}

const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && !value.length);

function changesOf(before: Values, after: Values, names: Map<string, Named>) {
  const shown = (field: string, value: unknown) => {
    if (isEmpty(value)) return null;
    if (!REFERENCES.includes(field)) return value;
    const named = [value].flat().map((id) => names.get(id as string) ?? null);
    return Array.isArray(value) ? named : named[0];
  };
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((field) => !TRACE_ONLY.has(field) && !REMOVED.has(field))
    .map((field) => ({
      field,
      before: shown(field, before[field]),
      after: shown(field, after[field]),
    }))
    .filter((change) => !isEmpty(change.before) || !isEmpty(change.after));
}
