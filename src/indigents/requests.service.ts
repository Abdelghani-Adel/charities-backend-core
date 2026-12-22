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
import { type IndigentInput, type RequestList } from './indigents.schemas.js';
import { IndigentsService } from './indigents.service.js';
import { readNationalId } from './national-id.js';

const SELECT = {
  id: true,
  status: true,
  nationalId: true,
  indigentId: true,
  payload: true,
  submittedAt: true,
  reviewedAt: true,
  reviewNote: true,
  charity: { select: { nameAr: true, nameEn: true } },
  submittedBy: { select: { fullName: true } },
} satisfies Prisma.IndigentRequestSelect;

type Row = Prisma.IndigentRequestGetPayload<{ select: typeof SELECT }>;

const toItem = ({ payload, submittedBy, ...row }: Row) => ({
  ...row,
  fullName: (payload as unknown as IndigentInput).fullName,
  submittedBy: submittedBy.fullName,
});

/** Requests to add someone to the registry (FR-C4, FR-C6). */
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
    return { type: 'add', ...charityScope(actor) };
  }

  async list(actor: Actor, { status, page }: RequestList) {
    const scope = this.scope(actor);
    const [groups, rows] = await Promise.all([
      this.prisma.indigentRequest.groupBy({
        by: ['status'],
        where: scope,
        _count: true,
      }),
      this.prisma.indigentRequest.findMany({
        where: { ...scope, status },
        // A reviewer's queue starts with whoever has waited longest
        orderBy: {
          submittedAt:
            status === 'pending' && !isCharityRole(actor.role) ? 'asc' : 'desc',
        },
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
    const own = { id, ...this.scope(actor) };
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
    change: () =>
      | Prisma.IndigentRequestUncheckedUpdateManyInput
      | Promise<Prisma.IndigentRequestUncheckedUpdateManyInput>,
  ) {
    const current = await tx.indigentRequest.findFirst({ where });
    if (!current) throw AppError.notFound('Request');
    const { count } =
      current.status === from
        ? await tx.indigentRequest.updateMany({
            where: { ...where, status: from },
            data: await change(),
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
