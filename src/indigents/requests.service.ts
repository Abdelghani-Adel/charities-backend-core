import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { type Actor, can, isCharityRole } from '../auth/actor.js';
import { charityScope } from '../auth/policies.js';
import { AppError } from '../common/errors/app-error.js';
import { PAGE_SIZE, paging } from '../common/paging.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { IndigentRequestStatus } from '../generated/prisma/enums.js';
import { ListsService } from '../lists/lists.service.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import type {
  EditRequest,
  IndigentChanges,
  IndigentInput,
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

/** The payload of an edit: the changed fields only, before and after (FR-C5). */
interface Edit {
  before: EditValues;
  after: IndigentChanges;
}

const toItem = ({ payload, submittedBy, indigent, ...row }: Row) => {
  const edit = row.type === 'edit';
  const person = edit ? indigent : (payload as unknown as IndigentInput);
  return {
    ...row,
    nationalId: person?.nationalId ?? null,
    fullName: person?.fullName ?? '',
    /** What an edit changes */
    fields: edit ? Object.keys((payload as unknown as Edit).after) : [],
    submittedBy: submittedBy.fullName,
  };
};

/** Requests to add someone to the registry or edit them (FR-C4 to FR-C6, FR-C9). */
@Injectable()
export class RequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly indigents: IndigentsService,
    private readonly lists: ListsService,
    private readonly audit: AuditService,
  ) {}

  /** A charity's own requests, or every charity's for a reviewer. */
  private scope(actor: Actor): Prisma.IndigentRequestWhereInput {
    if (!isCharityRole(actor.role) && !can(actor, 'indigents.review'))
      throw AppError.forbidden();
    return charityScope(actor);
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

  async get(actor: Actor, id: string) {
    const row = await this.prisma.indigentRequest.findFirst({
      where: { id, ...this.scope(actor) },
      select: SELECT,
    });
    if (!row) throw AppError.notFound('Request');
    if (row.type === 'edit')
      return { ...toItem(row), ...(await this.diff(row)) };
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
      await this.log('submitted', id, { ...payload, reason }, tx);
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
        );
        await this.log('resubmitted', id, { ...payload, reason }, tx);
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

  /** What to store for an edit: something must change, and a charity has one edit per person under review. */
  private async checkEdit(
    charityId: string,
    indigentId: string,
    changes: IndigentChanges,
    tx: Tx,
  ) {
    // Locks the person, so sending twice at once cannot pass the check below
    const { before, after } = await this.indigents.compare(
      indigentId,
      changes,
      tx,
    );
    const waiting = await tx.indigentRequest.findFirst({
      where: { type: 'edit', status: 'pending', indigentId, charityId },
    });
    if (waiting)
      throw AppError.conflict('An edit is under review', { field: 'edit' });
    if (!Object.keys(after).length)
      throw AppError.conflict('Nothing changes', { field: 'noChanges' });
    await this.indigents.assertNewChoices(before, after, tx);
    return { before, after } as Prisma.InputJsonObject;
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
      await this.log('submitted', id, input, tx);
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
      await this.log('resubmitted', id, input, tx);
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
    await this.move({ id, ...this.scope(actor) }, 'pending', tx, () => ({
      status,
      reviewNote: note ?? null,
      reviewedById: actor.id,
      reviewedAt: new Date(),
    }));
    await this.log(status, id, { note }, tx);
  }

  /** Changes a request only while it is in the expected status, so two people cannot both decide it. */
  private async move(
    where: Prisma.IndigentRequestWhereInput,
    from: IndigentRequestStatus,
    tx: Tx,
    change: (current: {
      indigentId: string | null;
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
  }

  private log(verb: string, id: string, after: unknown, tx: Tx) {
    return this.audit.record(
      {
        action: `indigent_request.${verb}`,
        entityType: 'indigent_request',
        entityId: id,
        after,
      },
      tx,
    );
  }
}
