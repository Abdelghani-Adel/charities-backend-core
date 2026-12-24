import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { type Actor, can, isCharityRole } from '../auth/actor.js';
import { AppError } from '../common/errors/app-error.js';
import { searchWords } from '../common/search-words.js';
import { PAGE_SIZE, paging } from '../common/paging.js';
import { nameSearchKey } from '../common/fields.js';
import type { Prisma } from '../generated/prisma/client.js';
import { ListsService } from '../lists/lists.service.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import {
  type IndigentChanges,
  type IndigentInput,
  type IndigentSearch,
  normalizePhone,
  toChangedData,
  toIndigentData,
} from './indigents.schemas.js';

const NAMED = { id: true, nameAr: true, nameEn: true } as const;

const ROW = {
  id: true,
  nationalId: true,
  fullName: true,
  birthDate: true,
  gender: true,
  district: { select: NAMED },
  types: {
    select: { type: { select: NAMED } },
    orderBy: { type: { nameAr: 'asc' } },
  },
  status: true,
  isFlagged: true,
} satisfies Prisma.IndigentSelect;

const PROFILE = {
  ...ROW,
  phones: true,
  address: true,
  maritalStatus: true,
  dependentsCount: true,
  occupation: true,
  monthlyIncome: true,
  healthConditions: true,
  needsDescription: true,
  consentGiven: true,
  createdAt: true,
  updatedAt: true,
  createdByCharity: { select: { nameAr: true, nameEn: true } },
} satisfies Prisma.IndigentSelect;

/** What an edit may change (FR-C5, FR-C9). */
const EDITABLE = {
  nationalId: true,
  fullName: true,
  phones: true,
  districtId: true,
  types: { select: { typeId: true } },
  address: true,
  maritalStatus: true,
  dependentsCount: true,
  occupation: true,
  monthlyIncome: true,
  healthConditions: true,
  needsDescription: true,
  status: true,
} satisfies Prisma.IndigentSelect;

/** Some of a person's fields, as stored in an edit request and the audit log. */
export type EditValues = Partial<Record<keyof IndigentChanges, unknown>>;

/** Types are a set; everything else is compared as it is. */
const same = (a: unknown, b: unknown, key: string) => {
  const text = (value: unknown) =>
    JSON.stringify(key === 'typeIds' ? [...(value as string[])].sort() : value);
  return text(a) === text(b);
};

/** Dates without a time, and the types without their link rows. */
const toItem = <T extends { birthDate: Date; types: { type: unknown }[] }>(
  row: T,
) => ({
  ...row,
  birthDate: row.birthDate.toISOString().slice(0, 10),
  types: row.types.map((link) => link.type as T['types'][number]['type']),
});

/** Finds people by words of a name in any order, the start of a National ID, or a phone. */
export function matchesText(q: string): Prisma.IndigentWhereInput {
  if (!q) return {};
  // The database reads these as wildcards
  q = q.replace(/[\\%_]/g, '\\$&');
  const digits = normalizePhone(q);
  return {
    OR: [
      { searchName: { contains: nameSearchKey(q) } },
      ...(/^\d+$/.test(digits)
        ? [{ nationalId: { startsWith: digits } }, { phones: { has: digits } }]
        : []),
      // People are often known by two of their names only
      {
        AND: searchWords(q).map((word) => ({ searchName: { contains: word } })),
      },
    ],
  };
}

/** The registry list's filters as a query. */
export function searchFilter(
  actor: Actor,
  {
    q,
    status,
    flagged,
    districtId,
    typeId,
    served,
  }: Omit<IndigentSearch, 'page'>,
): Prisma.IndigentWhereInput {
  if (served && !actor.charityId) throw AppError.forbidden();
  return {
    status,
    isFlagged: flagged,
    districtId,
    types: typeId ? { some: { typeId } } : undefined,
    aid: served
      ? { some: { charityId: actor.charityId!, status: 'active' } }
      : undefined,
    ...matchesText(q),
  };
}

@Injectable()
export class IndigentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lists: ListsService,
    private readonly audit: AuditService,
  ) {}

  /**
   * What a National ID means to the caller (UC-02): in the registry, waiting
   * for review, sent back to their own charity to complete, or free to add.
   */
  async lookup(actor: Actor, nationalId: string) {
    const found = await this.prisma.indigent.findUnique({
      where: { nationalId },
      select: ROW,
    });
    if (found) {
      return {
        result: 'found' as const,
        indigent: toItem(found),
      };
    }
    const open = await this.prisma.indigentRequest.findMany({
      where: {
        type: 'add',
        nationalId,
        OR: [
          { status: 'pending' },
          ...(actor.charityId
            ? [
                {
                  status: 'changes_requested' as const,
                  charityId: actor.charityId,
                },
              ]
            : []),
        ],
      },
      orderBy: { submittedAt: 'desc' },
      select: { id: true, status: true, charityId: true },
    });
    const request = open.find((r) => r.status === 'pending') ?? open[0];
    if (request) {
      // Another charity's request is only "under review", with no link to it
      const mayOpen = isCharityRole(actor.role)
        ? request.charityId === actor.charityId
        : can(actor, 'indigents.review');
      return {
        result: request.status as 'pending' | 'changes_requested',
        requestId: mayOpen ? request.id : null,
      };
    }
    return { result: 'none' as const };
  }

  /** The registry list, shared by the platform and every charity. */
  async search(
    actor: Actor,
    { page, distributionId, ...filters }: IndigentSearch,
  ) {
    const where = searchFilter(actor, filters);
    const [total, rows] = await Promise.all([
      this.prisma.indigent.count({ where }),
      this.prisma.indigent.findMany({
        where,
        orderBy: [{ searchName: 'asc' }, { id: 'asc' }],
        ...paging(page),
        select: ROW,
      }),
    ]);
    const listed =
      distributionId &&
      (await this.listedAt(
        actor,
        distributionId,
        rows.map((row) => row.id),
      ));
    return {
      total,
      pageSize: PAGE_SIZE,
      items: rows.map((row) => ({
        ...toItem(row),
        ...(listed && { listed: listed.has(row.id) }),
      })),
    };
  }

  /** Which of these people are on a distribution of the caller's own charity. */
  private async listedAt(
    { charityId }: Actor,
    distributionId: string,
    ids: string[],
  ) {
    if (!charityId) throw AppError.forbidden();
    const rows = await this.prisma.distributionPerson.findMany({
      where: {
        distributionId,
        distribution: { charityId },
        indigentId: { in: ids },
      },
      select: { indigentId: true },
    });
    return new Set(rows.map((row) => row.indigentId));
  }

  async get(actor: Actor, id: string) {
    const row = await this.prisma.indigent.findUnique({
      where: { id },
      select: PROFILE,
    });
    if (!row) throw AppError.notFound('Indigent');
    return {
      ...toItem(row),
      monthlyIncome: row.monthlyIncome?.toNumber() ?? null,
      openEdits: await this.openEdits(actor, id),
    };
  }

  /**
   * Edits of this person still waiting (UC-03): everyone learns that one is
   * under review, but only its own charity and reviewers can open it.
   */
  private async openEdits(actor: Actor, indigentId: string) {
    const rows = await this.prisma.indigentRequest.findMany({
      where: {
        type: 'edit',
        indigentId,
        OR: [
          { status: 'pending' },
          ...(actor.charityId
            ? [
                {
                  status: 'changes_requested' as const,
                  charityId: actor.charityId,
                },
              ]
            : []),
        ],
      },
      orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
      select: { id: true, status: true, charityId: true },
    });
    return rows.map(({ id, status, charityId }) => {
      const own = charityId !== null && charityId === actor.charityId;
      return {
        requestId: own || can(actor, 'indigents.review') ? id : null,
        status,
        own,
      };
    });
  }

  /** Changes without a request (FR-C12). */
  async edit(id: string, changes: IndigentChanges) {
    await this.prisma.$transaction(async (tx) => {
      const { before, after } = await this.compare(id, changes, tx);
      await this.assertNewChoices(before, after, tx);
      await this.write(id, before, after, tx);
    });
  }

  /** Applies an approved edit. Returns the values it replaced, for looking back at the request. */
  async applyChanges(id: string, changes: IndigentChanges, tx: Tx) {
    const { current, before, after } = await this.compare(id, changes, tx);
    await this.write(id, before, after, tx);
    return current;
  }

  /** The area and types must be offered, except types the person already has. */
  async assertNewChoices(before: EditValues, after: IndigentChanges, tx: Tx) {
    const had = (before.typeIds ?? []) as string[];
    await this.lists.assertOffered(
      {
        districtId: after.districtId,
        typeIds: after.typeIds?.filter((typeId) => !had.includes(typeId)),
      },
      tx,
    );
  }

  private async write(
    id: string,
    before: EditValues,
    after: IndigentChanges,
    tx: Tx,
  ) {
    if (!Object.keys(after).length) return;
    if (after.nationalId) await this.assertFree(after.nationalId, tx);
    const { typeIds } = after;
    await tx.indigent.update({
      where: { id },
      data: {
        ...toChangedData(after),
        ...(typeIds && {
          types: {
            deleteMany: {},
            create: typeIds.map((typeId) => ({ typeId })),
          },
        }),
      },
    });
    await this.audit.record(
      {
        action: 'indigent.updated',
        entityType: 'indigent',
        entityId: id,
        before,
        after,
      },
      tx,
    );
  }

  /**
   * What the changes would really change. Locks the person until the
   * transaction ends, so two edits cannot cross.
   */
  async compare(id: string, changes: IndigentChanges, tx: Tx) {
    await tx.$queryRaw`SELECT id FROM indigents WHERE id = ${id}::uuid FOR UPDATE`;
    const current = await this.valuesOf(id, changes, tx);
    const changed = Object.entries(changes).filter(
      ([key, value]) =>
        value !== undefined && !same(current[key as never], value, key),
    );
    const after = Object.fromEntries(changed) as IndigentChanges;
    const before = Object.fromEntries(
      changed.map(([key]) => [key, current[key as never]]),
    ) as EditValues;
    return { current, before, after };
  }

  /** The person's present values of the fields in `changes`. */
  async valuesOf(
    id: string,
    changes: EditValues,
    db: Tx | PrismaService = this.prisma,
  ): Promise<EditValues> {
    const row = await db.indigent.findUnique({
      where: { id },
      select: EDITABLE,
    });
    if (!row) throw AppError.notFound('Indigent');
    const { types, ...columns } = row;
    const values: Record<string, unknown> = {
      ...columns,
      monthlyIncome: row.monthlyIncome?.toNumber() ?? null,
      typeIds: types.map((link) => link.typeId),
    };
    return Object.fromEntries(
      Object.entries(changes)
        .filter(([, value]) => value !== undefined)
        .map(([key]) => [key, values[key]]),
    );
  }

  /** Adds without a request (FR-C12). */
  async addDirectly(actor: Actor, input: IndigentInput) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertFree(input.nationalId, tx);
      await this.lists.assertOffered(input, tx);
      const id = await this.create(input, { approvedById: actor.id }, tx);
      return { id };
    });
  }

  async create(
    input: IndigentInput,
    origin: { approvedById: string; createdByCharityId?: string | null },
    tx: Tx,
  ) {
    const { id } = await tx.indigent.create({
      data: {
        ...toIndigentData(input),
        ...origin,
        types: { create: input.typeIds.map((typeId) => ({ typeId })) },
      },
      select: { id: true },
    });
    await this.audit.record(
      {
        action: 'indigent.created',
        entityType: 'indigent',
        entityId: id,
        after: input,
      },
      tx,
    );
    return id;
  }

  async assertNotRegistered(nationalId: string, tx: Tx) {
    if (await tx.indigent.findUnique({ where: { nationalId } })) {
      throw AppError.conflict('National ID is registered', {
        field: 'nationalId.registered',
      });
    }
  }

  /** The names behind a request's choices, off entries too. */
  async namesOf({
    districtId,
    typeIds = [],
  }: {
    districtId?: string | null;
    typeIds?: string[];
  }) {
    const [district, types] = await Promise.all([
      districtId
        ? this.prisma.district.findUnique({
            where: { id: districtId },
            select: NAMED,
          })
        : null,
      this.prisma.indigentType.findMany({
        where: { id: { in: typeIds } },
        orderBy: { nameAr: 'asc' },
        select: NAMED,
      }),
    ]);
    return { district, types };
  }

  /** Neither registered nor waiting for review in another request. */
  async assertFree(nationalId: string, tx: Tx) {
    await this.assertNotRegistered(nationalId, tx);
    const pending = await tx.indigentRequest.findFirst({
      where: { type: 'add', status: 'pending', nationalId },
    });
    if (pending) {
      throw AppError.conflict('National ID is under review', {
        field: 'nationalId.pending',
      });
    }
  }

  /** Who may be the same person or family: same phone, or same birth date and first name (FR-C7). */
  async similarTo(input: IndigentInput) {
    const data = toIndigentData(input);
    const [firstName] = data.searchName.split(' ');
    const rows = await this.prisma.indigent.findMany({
      where: {
        nationalId: { not: data.nationalId },
        OR: [
          { phones: { hasSome: data.phones } },
          {
            birthDate: data.birthDate,
            searchName: { startsWith: firstName },
          },
        ],
      },
      take: 10,
      orderBy: { searchName: 'asc' },
      select: { id: true, fullName: true, nationalId: true, phones: true },
    });
    return rows.map(({ phones, ...row }) => ({
      ...row,
      reason: phones.some((p) => data.phones.includes(p))
        ? ('phone' as const)
        : ('name' as const),
    }));
  }
}
