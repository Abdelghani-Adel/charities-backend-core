import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { SessionService } from '../auth/session.service.js';
import { AppError } from '../common/errors/app-error.js';
import type { CharityStatus } from '../generated/prisma/enums.js';
import { ListsService } from '../lists/lists.service.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import {
  CHARITY_USER_ORDER,
  CHARITY_USER_SELECT,
  UsersService,
} from '../users/users.service.js';
import type { CreateCharity, UpdateCharity } from './charities.schemas.js';

@Injectable()
export class CharitiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly sessions: SessionService,
    private readonly lists: ListsService,
    private readonly audit: AuditService,
  ) {}

  /** Every charity. A city has tens of them, so the list is not paged. */
  async list() {
    const rows = await this.prisma.charity.findMany({
      orderBy: { nameAr: 'asc' },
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
        users: { orderBy: CHARITY_USER_ORDER, select: CHARITY_USER_SELECT },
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
