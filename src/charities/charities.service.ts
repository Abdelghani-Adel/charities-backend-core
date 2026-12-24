import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { SessionService } from '../auth/session.service.js';
import { AppError } from '../common/errors/app-error.js';
import { searchKey } from '../common/fields.js';
import { paging } from '../common/paging.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { CharityStatus } from '../generated/prisma/enums.js';
import { ListsService } from '../lists/lists.service.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { UsersService } from '../users/users.service.js';
import type {
  CharityList,
  CreateCharity,
  UpdateCharity,
} from './charities.schemas.js';

const ORDER = [
  { nameAr: 'asc' },
  { id: 'asc' },
] satisfies Prisma.CharityOrderByWithRelationInput[];

@Injectable()
export class CharitiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly sessions: SessionService,
    private readonly lists: ListsService,
    private readonly audit: AuditService,
  ) {}

  options() {
    return this.prisma.charity.findMany({
      orderBy: ORDER,
      select: { id: true, nameAr: true, nameEn: true },
    });
  }

  async list({ q, page, size }: CharityList) {
    const where = q ? { id: { in: await this.matching(q) } } : {};
    const [total, rows] = await Promise.all([
      this.prisma.charity.count({ where }),
      this.page(where, page, size),
    ]);
    return { total, pageSize: size, items: rows };
  }

  /** Compared here, not in SQL, to fold Arabic spellings; a city has tens of charities. */
  private async matching(q: string) {
    const wanted = searchKey(q);
    const all = await this.prisma.charity.findMany({
      select: { id: true, nameAr: true, nameEn: true, licenseNumber: true },
    });
    return all
      .filter((c) =>
        [c.nameAr, c.nameEn ?? '', c.licenseNumber].some((text) =>
          searchKey(text).includes(wanted),
        ),
      )
      .map((c) => c.id);
  }

  private async page(
    where: Prisma.CharityWhereInput,
    page: number,
    size: number,
  ) {
    const rows = await this.prisma.charity.findMany({
      where,
      orderBy: ORDER,
      ...paging(page, size),
      select: {
        id: true,
        nameAr: true,
        nameEn: true,
        licenseNumber: true,
        status: true,
        district: { select: { nameAr: true, nameEn: true } },
        users: {
          where: { role: 'charity_owner' },
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: { fullName: true },
        },
        _count: { select: { users: true } },
      },
    });
    return rows.map(({ users, _count, ...charity }) => ({
      ...charity,
      ownerName: users[0]?.fullName ?? null,
      userCount: _count.users,
    }));
  }

  async get(id: string) {
    const charity = await this.prisma.charity.findUnique({
      where: { id },
      select: {
        id: true,
        nameAr: true,
        nameEn: true,
        licenseNumber: true,
        phone: true,
        email: true,
        district: { select: { id: true, nameAr: true, nameEn: true } },
        address: true,
        status: true,
        createdAt: true,
      },
    });
    if (!charity) throw AppError.notFound('Charity');
    return charity;
  }

  /** Registers a charity together with its owner's account (FR-B1, FR-B2): both or neither. */
  async create(actor: Actor, { owner, ...profile }: CreateCharity) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertLicenseFree(profile.licenseNumber, tx);
      await this.lists.assertOffered(profile, tx);
      const charity = await tx.charity.create({
        data: { ...profile, createdById: actor.id },
      });
      await this.audit.record(
        {
          action: 'charity.created',
          entityType: 'charity',
          entityId: charity.id,
          after: profile,
        },
        tx,
      );
      await this.users.create(
        actor,
        { ...owner, role: 'charity_owner', charityId: charity.id },
        tx,
      );
      return { id: charity.id };
    });
  }

  async update(id: string, input: UpdateCharity) {
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.charity.findUnique({ where: { id } });
      if (!current) throw AppError.notFound('Charity');

      const changed = (Object.keys(input) as (keyof UpdateCharity)[]).filter(
        (key) => input[key] !== undefined && input[key] !== current[key],
      );
      if (!changed.length) return;
      if (changed.includes('licenseNumber'))
        await this.assertLicenseFree(input.licenseNumber!, tx);
      if (changed.includes('districtId'))
        await this.lists.assertOffered(input, tx);

      const pick = (from: UpdateCharity) =>
        Object.fromEntries(changed.map((key) => [key, from[key]]));
      await tx.charity.update({ where: { id }, data: pick(input) });
      await this.audit.record(
        {
          action: 'charity.updated',
          entityType: 'charity',
          entityId: id,
          before: pick(current as UpdateCharity),
          after: pick(input),
        },
        tx,
      );
    });
  }

  /** Suspending signs out every user of the charity; none can sign in until it is active again (FR-B3). */
  async setStatus(id: string, status: CharityStatus) {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.charity.updateMany({
        where: { id, status: { not: status } },
        data: { status },
      });
      if (!count) {
        if (!(await tx.charity.findUnique({ where: { id } })))
          throw AppError.notFound('Charity');
        return; // already so
      }
      if (status === 'suspended')
        await this.sessions.revokeAllForCharity(id, tx);
      await this.audit.record(
        {
          action:
            status === 'suspended' ? 'charity.suspended' : 'charity.activated',
          entityType: 'charity',
          entityId: id,
        },
        tx,
      );
    });
  }

  private async assertLicenseFree(licenseNumber: string, tx: Tx) {
    if (await tx.charity.findUnique({ where: { licenseNumber } })) {
      throw AppError.conflict('License number is registered', {
        field: 'licenseNumber',
      });
    }
  }
}
