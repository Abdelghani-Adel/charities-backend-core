import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { type Actor, can, isCharityRole } from '../auth/actor.js';
import { assertPlatformRole } from '../auth/policies.js';
import { AppError } from '../common/errors/app-error.js';
import { searchKey } from '../common/fields.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import {
  type IndigentInput,
  type IndigentSearch,
  normalizePhone,
  PAGE_SIZE,
  paging,
  toIndigentData,
} from './indigents.schemas.js';

const ROW = {
  id: true,
  nationalId: true,
  fullName: true,
  birthDate: true,
  gender: true,
  area: true,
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

const dateOnly = (date: Date) => date.toISOString().slice(0, 10);

@Injectable()
export class IndigentsService {
  constructor(
    private readonly prisma: PrismaService,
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
        indigent: { ...found, birthDate: dateOnly(found.birthDate) },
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

  /** The registry list. Charities look people up by National ID only, so they cannot browse it by name. */
  async search(actor: Actor, { q, status, page }: IndigentSearch) {
    assertPlatformRole(actor);
    const digits = normalizePhone(q);
    const where: Prisma.IndigentWhereInput = {
      status,
      ...(q && {
        OR: [
          { searchName: { contains: searchKey(q) } },
          ...(/^\d+$/.test(digits)
            ? [
                { nationalId: { startsWith: digits } },
                { phones: { has: digits } },
              ]
            : []),
        ],
      }),
    };
    const [total, rows] = await Promise.all([
      this.prisma.indigent.count({ where }),
      this.prisma.indigent.findMany({
        where,
        orderBy: [{ searchName: 'asc' }, { id: 'asc' }],
        ...paging(page),
        select: ROW,
      }),
    ]);
    return {
      total,
      pageSize: PAGE_SIZE,
      items: rows.map((r) => ({ ...r, birthDate: dateOnly(r.birthDate) })),
    };
  }

  async get(id: string) {
    const row = await this.prisma.indigent.findUnique({
      where: { id },
      select: PROFILE,
    });
    if (!row) throw AppError.notFound('Indigent');
    return {
      ...row,
      birthDate: dateOnly(row.birthDate),
      monthlyIncome: row.monthlyIncome?.toNumber() ?? null,
    };
  }

  /** Adds without a request (FR-C12). */
  async addDirectly(actor: Actor, input: IndigentInput) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertFree(input.nationalId, tx);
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
      data: { ...toIndigentData(input), ...origin },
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
