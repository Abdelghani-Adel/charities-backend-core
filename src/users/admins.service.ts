import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import {
  ADMIN_GRANT_TO_PERMISSION,
  type GrantablePermission,
  grantFor,
} from '../auth/permissions.js';
import { AppError } from '../common/errors/app-error.js';
import { type PageQuery, paging } from '../common/paging.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { type NewUser, USER_SELECT, UsersService } from './users.service.js';

@Injectable()
export class AdminsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly audit: AuditService,
  ) {}

  async list({ page, size }: PageQuery) {
    const [total, rows] = await Promise.all([
      this.prisma.user.count({ where: { role: 'admin' } }),
      this.prisma.user.findMany({
        where: { role: 'admin' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        ...paging(page, size),
        select: {
          ...USER_SELECT,
          permissions: { select: { permission: true } },
        },
      }),
    ]);
    return {
      total,
      pageSize: size,
      items: rows.map(({ permissions, ...user }) => ({
        ...user,
        permissions: permissions.map(
          (p) => ADMIN_GRANT_TO_PERMISSION[p.permission],
        ),
      })),
    };
  }

  async create(
    actor: Actor,
    {
      permissions,
      ...input
    }: Omit<NewUser, 'role' | 'charityId'> & {
      permissions: GrantablePermission[];
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { id } = await this.users.create(
        actor,
        { ...input, role: 'admin', charityId: null },
        tx,
      );
      await this.replace(actor, id, permissions, tx);
      return { id };
    });
  }

  /** Takes effect on the admin's next request, since each one reads the grants again. */
  async setPermissions(
    actor: Actor,
    id: string,
    permissions: GrantablePermission[],
  ) {
    await this.prisma.$transaction(async (tx) => {
      const admin = await tx.user.findFirst({ where: { id, role: 'admin' } });
      if (!admin) throw AppError.notFound('Admin');
      await this.replace(actor, id, permissions, tx);
    });
  }

  private async replace(
    actor: Actor,
    userId: string,
    permissions: GrantablePermission[],
    tx: Tx,
  ) {
    const held = await tx.adminPermission.findMany({ where: { userId } });
    const before = held.map((p) => ADMIN_GRANT_TO_PERMISSION[p.permission]);
    const added = permissions.filter((p) => !before.includes(p));
    const removed = before.filter((p) => !permissions.includes(p));
    if (!added.length && !removed.length) return;

    await tx.adminPermission.deleteMany({
      where: { userId, permission: { in: removed.map(grantFor) } },
    });
    await tx.adminPermission.createMany({
      data: added.map((p) => ({
        userId,
        permission: grantFor(p),
        grantedById: actor.id,
      })),
    });
    await this.audit.record(
      {
        action: 'user.permissions_changed',
        entityType: 'user',
        entityId: userId,
        before: { permissions: before.toSorted() },
        after: { permissions: permissions.toSorted() },
      },
      tx,
    );
  }
}
