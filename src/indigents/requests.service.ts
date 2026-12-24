import { Injectable } from '@nestjs/common';
import { type AidChange, AidService } from '../aid/aid.service.js';
import { AuditService } from '../audit/audit.service.js';
import { type Actor, can, isCharityRole } from '../auth/actor.js';
import { visibleRequests } from '../auth/policies.js';
import { AppError } from '../common/errors/app-error.js';
import { PAGE_SIZE, paging } from '../common/paging.js';
import type { Prisma } from '../generated/prisma/client.js';
import type {
  IndigentRequestStatus,
  IndigentRequestType,
} from '../generated/prisma/enums.js';
import { ListsService } from '../lists/lists.service.js';
import {
  adminsWith,
  NotificationsService,
  type NotificationType,
  senderAndOwners,
} from '../notifications/notifications.service.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import type {
  AidRequest,
  EditRequest,
  IndigentChanges,
  IndigentInput,
  NewAidRequest,
  NewEditRequest,
  RequestList,
} from './indigents.schemas.js';
import { type EditValues, IndigentsService } from './indigents.service.js';
import { readNationalId } from './national-id.js';

const SELECT = {
  id: true,
  type: true,
  status: true,
  nationalId: true,
  indigentId: true,
  aidId: true,
  payload: true,
  reason: true,
  indigent: { select: { nationalId: true, fullName: true } },
  submittedAt: true,
  reviewedAt: true,
  reviewNote: true,
  charity: { select: { nameAr: true, nameEn: true } },
  submittedBy: { select: { fullName: true } },
} satisfies Prisma.IndigentRequestSelect;

type Row = Prisma.IndigentRequestGetPayload<{ select: typeof SELECT }>;

/** Not decided yet: with the reviewer, or back with its charity to complete */
const OPEN = {
  in: ['pending', 'changes_requested'],
} satisfies Prisma.EnumIndigentRequestStatusFilter;

/** The payload of an edit: the changed fields only, before and after (FR-C5). */
interface Edit {
  before: EditValues;
  after: IndigentChanges;
}

const toItem = ({ payload, submittedBy, indigent, ...row }: Row) => {
  const add = row.type === 'add';
  const person = add ? (payload as unknown as IndigentInput) : indigent;
  return {
    ...row,
    nationalId: person?.nationalId ?? null,
    fullName: person?.fullName ?? '',
    /** What an edit or a correction changes */
    fields: add ? [] : Object.keys((payload as unknown as Edit).after),
    submittedBy: submittedBy.fullName,
  };
};

const NEWS = {
  approved: 'request_approved',
  rejected: 'request_rejected',
  changes_requested: 'request_returned',
} as const satisfies Record<string, NotificationType>;

const isAidRequest = (type: IndigentRequestType) =>
  type === 'aid_correct' || type === 'aid_cancel';

/**
 * What charities ask the platform to decide: adding someone to the registry or
 * editing them (FR-C4 to FR-C6, FR-C9), and changing older aid (FR-D6).
 */
@Injectable()
export class RequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly indigents: IndigentsService,
    private readonly aid: AidService,
    private readonly lists: ListsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  private scope(actor: Actor): Prisma.IndigentRequestWhereInput {
    if (!isCharityRole(actor.role) && !can(actor, 'indigents.review'))
      throw AppError.forbidden();
    return visibleRequests(actor);
  }

  async list(actor: Actor, { status, type, page }: RequestList) {
    const scope = { ...this.scope(actor), type };
    const [groups, rows] = await Promise.all([
      this.prisma.indigentRequest.groupBy({
        by: ['status'],
        where: scope,
        _count: true,
      }),
      this.prisma.indigentRequest.findMany({
        where: { ...scope, status },
        // A reviewer's queue starts with whoever has waited longest
        orderBy: [
          {
            submittedAt:
              status === 'pending' && !isCharityRole(actor.role)
                ? 'asc'
                : 'desc',
          },
          { id: 'asc' },
        ],
        ...paging(page),
        select: SELECT,
      }),
    ]);
    const counts: Record<IndigentRequestStatus, number> = {
      pending: 0,
      changes_requested: 0,
      approved: 0,
      rejected: 0,
    };
    for (const g of groups) counts[g.status] = g._count;
    return {
      counts,
      total: status
        ? counts[status]
        : Object.values(counts).reduce((a, b) => a + b, 0),
      pageSize: PAGE_SIZE,
      items: rows.map(toItem),
    };
  }

  /** For the dashboard: how many requests are open. */
  async open(actor: Actor) {
    const scope = this.scope(actor);
    const [pending, toComplete] = await Promise.all(
      (['pending', 'changes_requested'] as const).map((status) =>
        this.prisma.indigentRequest.count({ where: { ...scope, status } }),
      ),
    );
    return { pending, toComplete };
  }

  /** How many requests of each type wait for a reviewer, and since when. */
  async waiting(actor: Actor) {
    const groups = await this.prisma.indigentRequest.groupBy({
      by: ['type'],
      where: { ...this.scope(actor), status: 'pending' },
      orderBy: { type: 'asc' },
      _count: true,
      _min: { submittedAt: true },
    });
    return groups.map(({ type, _count, _min }) => ({
      type,
      count: _count,
      oldest: _min.submittedAt!,
    }));
  }

  async get(actor: Actor, id: string) {
    const row = await this.prisma.indigentRequest.findFirst({
      where: { id, ...this.scope(actor) },
      select: SELECT,
    });
    if (!row) throw AppError.notFound('Request');
    if (row.type === 'edit')
      return { ...toItem(row), ...(await this.diff(row)) };
    if (isAidRequest(row.type)) {
      const open =
        row.status === 'pending' || row.status === 'changes_requested';
      const change = row.payload as unknown as AidChange;
      return {
        ...toItem(row),
        ...(await this.aid.describeRequest(actor, row.aidId!, change, open)),
      };
    }
    const data = row.payload as unknown as IndigentInput;
    return {
      ...toItem(row),
      data: {
        ...data,
        ...readNationalId(data.nationalId)!,
        ...(await this.indigents.namesOf(data)),
      },
      similar:
        !isCharityRole(actor.role) && row.status === 'pending'
          ? await this.indigents.similarTo(data)
          : [],
    };
  }

  /**
   * Both sides of an edit. While it is open, "before" is what the registry says
   * now; once decided, what it said then.
   */
  private async diff({ status, indigentId, payload }: Row) {
    const edit = payload as unknown as Edit;
    const decided = status === 'approved' || status === 'rejected';
    const before =
      decided || !indigentId
        ? edit.before
        : await this.indigents.valuesOf(indigentId, edit.after);
    const named = async (values: EditValues) => {
      const { districtId, typeIds } = values as IndigentChanges;
      const names = await this.indigents.namesOf({ districtId, typeIds });
      return {
        ...values,
        ...('districtId' in values && { district: names.district }),
        ...('typeIds' in values && { types: names.types }),
      };
    };
    return { before: await named(before), after: await named(edit.after) };
  }

  /** Asks to change a registered person; nothing changes until a reviewer approves (BR-2). */
  async submitEdit(
    actor: Actor,
    { indigentId, changes, reason }: NewEditRequest,
  ) {
    // Platform users edit directly instead
    if (!actor.charityId) throw AppError.forbidden();
    const { charityId } = actor;
    return this.prisma.$transaction(async (tx) => {
      const payload = await this.checkEdit(charityId, indigentId, changes, tx);
      const { id } = await tx.indigentRequest.create({
        data: {
          type: 'edit',
          indigentId,
          charityId,
          submittedById: actor.id,
          payload,
          reason,
        },
      });
      await this.sent(actor, 'submitted', id, { ...payload, reason }, tx);
      return { id };
    });
  }

  /** The same for an edit the reviewer returned for changes. */
  async resubmitEdit(
    actor: Actor,
    id: string,
    { changes, reason }: EditRequest,
  ) {
    const { charityId } = actor;
    if (!charityId) throw AppError.forbidden();
    const own = { id, type: 'edit' as const, ...this.scope(actor) };
    await this.prisma.$transaction(async (tx) => {
      await this.move(own, 'changes_requested', tx, async ({ indigentId }) => {
        const payload = await this.checkEdit(
          charityId,
          indigentId!,
          changes,
          tx,
          id,
        );
        await this.sent(actor, 'resubmitted', id, { ...payload, reason }, tx);
        return {
          status: 'pending',
          payload,
          reason,
          submittedById: actor.id,
          submittedAt: new Date(),
        };
      });
    });
  }

  /** What to store for an edit: something must change, and a charity has one open edit per person. */
  private async checkEdit(
    charityId: string,
    indigentId: string,
    changes: IndigentChanges,
    tx: Tx,
    /** The request being sent again does not stand in its own way */
    except?: string,
  ) {
    // Locks the person, so sending twice at once cannot pass the check below
    const { before, after } = await this.indigents.compare(
      indigentId,
      changes,
      tx,
    );
    const waiting = await tx.indigentRequest.findFirst({
      where: {
        type: 'edit',
        status: OPEN,
        indigentId,
        charityId,
        id: except && { not: except },
      },
    });
    if (waiting)
      throw AppError.conflict('An edit is under review', { field: 'edit' });
    if (!Object.keys(after).length)
      throw AppError.conflict('Nothing changes', { field: 'noChanges' });
    await this.indigents.assertNewChoices(before, after, tx);
    return { before, after } as Prisma.InputJsonObject;
  }

  /** Asks to correct or cancel aid the charity can no longer change itself. */
  async submitAid(actor: Actor, { aidId, ...input }: NewAidRequest) {
    const { charityId } = actor;
    if (!charityId) throw AppError.forbidden();
    const { type, reason } = input;
    return this.prisma.$transaction(async (tx) => {
      const { indigentId, payload } = await this.checkAid(
        actor,
        aidId,
        input,
        tx,
      );
      const { id } = await tx.indigentRequest.create({
        data: {
          type,
          aidId,
          indigentId,
          charityId,
          submittedById: actor.id,
          payload,
          reason,
        },
      });
      await this.sent(
        actor,
        'submitted',
        id,
        { aidId, ...payload, reason },
        tx,
        type,
      );
      return { id };
    });
  }

  /** The same for one the reviewer returned for changes. */
  async resubmitAid(actor: Actor, id: string, input: AidRequest) {
    if (!actor.charityId) throw AppError.forbidden();
    const { type, reason } = input;
    const own = { id, type, ...this.scope(actor) };
    await this.prisma.$transaction(async (tx) => {
      await this.move(own, 'changes_requested', tx, async ({ aidId }) => {
        const { payload } = await this.checkAid(actor, aidId!, input, tx, id);
        await this.sent(
          actor,
          'resubmitted',
          id,
          { aidId, ...payload, reason },
          tx,
          type,
        );
        return {
          status: 'pending',
          payload,
          reason,
          submittedById: actor.id,
          submittedAt: new Date(),
        };
      });
    });
  }

  /** What to store for it: a correction must change something, and there is one open request per aid. */
  private async checkAid(
    actor: Actor,
    aidId: string,
    input: AidRequest,
    tx: Tx,
    except?: string,
  ) {
    const correction = input.type === 'aid_correct' ? input.changes : null;
    // Locks the aid, so sending twice at once cannot pass the check below
    const { indigentId, before, after } = await this.aid.forRequest(
      actor,
      aidId,
      correction,
      tx,
    );
    const waiting = await tx.indigentRequest.findFirst({
      where: { aidId, status: OPEN, id: except && { not: except } },
    });
    if (waiting)
      throw AppError.conflict('A request is under review', {
        field: 'aidRequest',
      });
    if (correction && !Object.keys(after).length)
      throw AppError.conflict('Nothing changes', { field: 'noChanges' });
    return { indigentId, payload: { before, after } };
  }

  async submit(actor: Actor, input: IndigentInput) {
    // Platform users add directly instead
    if (!actor.charityId) throw AppError.forbidden();
    const { charityId } = actor;
    return this.prisma.$transaction(async (tx) => {
      await this.indigents.assertFree(input.nationalId, tx);
      await this.lists.assertOffered(input, tx);
      const { id } = await tx.indigentRequest.create({
        data: {
          type: 'add',
          nationalId: input.nationalId,
          charityId,
          submittedById: actor.id,
          payload: input,
        },
      });
      await this.sent(actor, 'submitted', id, input, tx);
      return { id };
    });
  }

  /** Puts a request the reviewer returned for changes back in the queue. */
  async resubmit(actor: Actor, id: string, input: IndigentInput) {
    if (!actor.charityId) throw AppError.forbidden();
    const own = { id, type: 'add' as const, ...this.scope(actor) };
    await this.prisma.$transaction(async (tx) => {
      await this.move(own, 'changes_requested', tx, async () => {
        await this.indigents.assertFree(input.nationalId, tx);
        await this.lists.assertOffered(input, tx);
        return {
          status: 'pending',
          nationalId: input.nationalId,
          payload: input,
          submittedById: actor.id,
          submittedAt: new Date(),
        };
      });
      await this.sent(actor, 'resubmitted', id, input, tx);
    });
  }

  async approve(actor: Actor, id: string, note?: string | null) {
    return this.prisma.$transaction(async (tx) => {
      await this.decide(actor, id, 'approved', note, tx);
      const request = await tx.indigentRequest.findUniqueOrThrow({
        where: { id },
      });
      if (request.type === 'edit') {
        const { after } = request.payload as unknown as Edit;
        const indigentId = request.indigentId!;
        // Kept as it was at this moment, for looking back at the request
        const before = await this.indigents.applyChanges(indigentId, after, tx);
        await tx.indigentRequest.update({
          where: { id },
          data: { payload: { before, after } as Prisma.InputJsonObject },
        });
        return { indigentId };
      }
      if (isAidRequest(request.type)) {
        const { after } = request.payload as unknown as AidChange;
        const before = await this.aid.applyRequest(
          actor,
          request.aidId!,
          {
            cancel: request.type === 'aid_cancel',
            after,
            reason: request.reason ?? '',
          },
          tx,
        );
        await tx.indigentRequest.update({
          where: { id },
          data: { payload: { before, after } },
        });
        return { indigentId: request.indigentId };
      }
      const input = request.payload as unknown as IndigentInput;
      await this.indigents.assertNotRegistered(input.nationalId, tx);
      const indigentId = await this.indigents.create(
        input,
        { approvedById: actor.id, createdByCharityId: request.charityId },
        tx,
      );
      await tx.indigentRequest.update({
        where: { id },
        data: { indigentId },
      });
      return { indigentId };
    });
  }

  async refuse(
    actor: Actor,
    id: string,
    status: 'rejected' | 'changes_requested',
    note: string,
  ) {
    await this.prisma.$transaction((tx) =>
      this.decide(actor, id, status, note, tx),
    );
  }

  private async decide(
    actor: Actor,
    id: string,
    status: 'approved' | 'rejected' | 'changes_requested',
    note: string | null | undefined,
    tx: Tx,
  ) {
    const scope = { id, ...this.scope(actor) };
    const request = await this.move(scope, 'pending', tx, () => ({
      status,
      reviewNote: note ?? null,
      reviewedById: actor.id,
      reviewedAt: new Date(),
    }));
    await this.log(status, id, { note }, tx, request.type);
    await this.notifications.settle(id, tx);
    await this.notifications.send(
      actor,
      NEWS[status],
      id,
      senderAndOwners(request),
      tx,
    );
  }

  /** Changes a request only while it is in the expected status, so two people cannot both decide it. */
  private async move(
    where: Prisma.IndigentRequestWhereInput,
    from: IndigentRequestStatus,
    tx: Tx,
    change: (current: {
      indigentId: string | null;
      aidId: string | null;
    }) =>
      | Prisma.IndigentRequestUncheckedUpdateManyInput
      | Promise<Prisma.IndigentRequestUncheckedUpdateManyInput>,
  ) {
    const current = await tx.indigentRequest.findFirst({ where });
    if (!current) throw AppError.notFound('Request');
    const { count } =
      current.status === from
        ? await tx.indigentRequest.updateMany({
            where: { ...where, status: from },
            data: await change(current),
          })
        : { count: 0 };
    if (!count)
      throw AppError.conflict(`Request is not ${from}`, { field: 'request' });
    return current;
  }

  /** Records a request that now waits for a decision, and tells those who can take it. */
  private async sent(
    actor: Actor,
    verb: 'submitted' | 'resubmitted',
    id: string,
    after: unknown,
    tx: Tx,
    type?: IndigentRequestType,
  ) {
    await this.log(verb, id, after, tx, type);
    const { aid } = await tx.indigentRequest.findUniqueOrThrow({
      where: { id },
      select: { aid: { select: { visibility: true } } },
    });
    await this.notifications.send(
      actor,
      `request_${verb}`,
      id,
      // Not every reviewer may know of private aid (BR-3)
      aid?.visibility === 'private'
        ? adminsWith('indigents_review', 'reports_view_all')
        : adminsWith('indigents_review'),
      tx,
    );
  }

  private log(
    verb:
      | 'submitted'
      | 'resubmitted'
      | 'approved'
      | 'rejected'
      | 'changes_requested',
    id: string,
    after: unknown,
    tx: Tx,
    type: IndigentRequestType = 'add',
  ) {
    const entityType = isAidRequest(type) ? 'aid_request' : 'indigent_request';
    return this.audit.record(
      {
        action: `${entityType}.${verb}`,
        entityType,
        entityId: id,
        after,
      },
      tx,
    );
  }
}
