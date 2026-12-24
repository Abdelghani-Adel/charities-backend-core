import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { type Actor, can } from '../auth/actor.js';
import { PasswordService } from '../auth/password.service.js';
import {
  EMPLOYEE_PERMISSIONS,
  type EmployeePermission,
  effectivePermissions,
  GRANT_TO_PERMISSION,
  type GrantablePermission,
  grantFor,
  isEmployeeExtra,
  type Permission,
  withheldFor,
} from '../auth/permissions.js';
import { assertCanActOnUser, charityScope } from '../auth/policies.js';
import { SessionService } from '../auth/session.service.js';
import { AppError } from '../common/errors/app-error.js';
import { type PageQuery, paging } from '../common/paging.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { Role } from '../generated/prisma/enums.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';

/** What the people who manage accounts see of each one. */
export const USER_SELECT = {
  id: true,
  fullName: true,
  username: true,
  phone: true,
  role: true,
  isActive: true,
  mustChangePassword: true,
  lastLoginAt: true,
} satisfies Prisma.UserSelect;

const HELD_SELECT = {
  role: true,
  permissions: { select: { permission: true } },
  withheldPermissions: true,
} satisfies Prisma.UserSelect;

/** What is switched on for an employee; nothing for others, who have no switches. */
const chosenFor = (
  user: Prisma.UserGetPayload<{ select: typeof HELD_SELECT }>,
): EmployeePermission[] => {
  if (user.role !== 'charity_employee') return [];
  const held = effectivePermissions(
    user.role,
    user.permissions.map((p) => p.permission),
    user.withheldPermissions,
  );
  return EMPLOYEE_PERMISSIONS.filter((p) => held.has(p));
};

export interface NewUser {
  fullName: string;
  phone: string | null;
  username: string;
  password: string;
  role: Role;
  charityId: string | null;
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async listForCharity(
    actor: Actor,
    charityId: string,
    { page, size }: PageQuery,
  ) {
    await this.assertCharityInReach(actor, charityId);
    const [total, rows] = await Promise.all([
      this.prisma.user.count({ where: { charityId } }),
      this.prisma.user.findMany({
        where: { charityId },
        // Enum order puts the owner before employees
        orderBy: [{ role: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        ...paging(page, size),
        select: {
          ...USER_SELECT,
          ...HELD_SELECT,
        },
      }),
    ]);
    return {
      total,
      pageSize: size,
      items: rows.map(({ permissions, withheldPermissions, ...user }) => ({
        ...user,
        permissions: chosenFor({ ...user, permissions, withheldPermissions }),
      })),
    };
  }

  /** Adds an employee: owners to their own charity, platform admins to any (FR-B4). */
  async createEmployee(
    actor: Actor,
    charityId: string,
    {
      permissions,
      ...input
    }: Omit<NewUser, 'role' | 'charityId'> & {
      permissions?: EmployeePermission[];
    },
  ) {
    await this.assertCharityInReach(actor, charityId);
    if (permissions && !can(actor, 'charity.employees.grant'))
      throw AppError.forbidden();
    return this.prisma.$transaction(async (tx) => {
      const user = await this.create(
        actor,
        { ...input, role: 'charity_employee', charityId },
        tx,
      );
      if (permissions)
        await this.choosePermissions(actor, user.id, permissions, tx);
      return { id: user.id };
    });
  }

  /** Corrects someone's contact details. Role, charity and username never change. */
  async update(
    actor: Actor,
    id: string,
    input: { fullName?: string; phone?: string },
  ) {
    const user = await this.findTarget(id);
    assertCanActOnUser(actor, user, 'edit');

    await this.prisma.$transaction(async (tx) => {
      const before = await tx.user.findUniqueOrThrow({
        where: { id },
        select: { fullName: true, phone: true },
      });
      const after = {
        fullName: input.fullName ?? before.fullName,
        phone: input.phone ?? before.phone,
      };
      if (after.fullName === before.fullName && after.phone === before.phone)
        return;
      await tx.user.update({ where: { id }, data: after });
      await this.audit.record(
        {
          action: 'user.updated',
          entityType: 'user',
          entityId: id,
          before,
          after,
        },
        tx,
      );
    });
  }

  /**
   * Creates an account inside the caller's transaction. The password is
   * temporary: the user must change it at first login. The caller checks who
   * may create which role.
   */
  async create(actor: Actor, input: NewUser, tx: Tx) {
    const { password, ...data } = input;
    this.passwords.assertAcceptable(password, data.username);
    if (await tx.user.findUnique({ where: { username: data.username } })) {
      throw AppError.conflict('Username is taken', { field: 'username' });
    }
    const user = await tx.user.create({
      data: {
        ...data,
        passwordHash: await this.passwords.hash(password),
        mustChangePassword: true,
        createdById: actor.id,
      },
    });
    await this.audit.record(
      {
        action: 'user.created',
        entityType: 'user',
        entityId: user.id,
        after: data,
      },
      tx,
    );
    return user;
  }

  /** Sets a temporary password for someone else (FR-A3) and signs them out everywhere. */
  async resetPassword(actor: Actor, id: string, newPassword: string) {
    // Your own password changes through /auth/change-password, which asks for the current one.
    if (actor.id === id) throw AppError.forbidden();
    const user = await this.findTarget(id);
    assertCanActOnUser(actor, user, 'reset_password');
    this.passwords.assertAcceptable(newPassword, user.username);
    const passwordHash = await this.passwords.hash(newPassword);

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: {
          passwordHash,
          mustChangePassword: true,
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      await this.sessions.revokeAllForUser(id, tx);
      await this.audit.record(
        { action: 'user.password_reset', entityType: 'user', entityId: id },
        tx,
      );
    });
  }

  /** Turns an account on or off (FR-A5). Turning it off ends its sessions. */
  async setActive(actor: Actor, id: string, isActive: boolean) {
    const user = await this.findTarget(id);
    assertCanActOnUser(actor, user, isActive ? 'activate' : 'deactivate');

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.user.updateMany({
        where: { id, isActive: !isActive },
        data: { isActive },
      });
      if (!count) return; // already so
      if (!isActive) await this.sessions.revokeAllForUser(id, tx);
      await this.audit.record(
        {
          action: isActive ? 'user.activated' : 'user.deactivated',
          entityType: 'user',
          entityId: id,
        },
        tx,
      );
    });
  }

  /** All that an employee may do. Applies from their next request. */
  async setEmployeePermissions(
    actor: Actor,
    id: string,
    permissions: EmployeePermission[],
  ) {
    assertCanActOnUser(actor, await this.findTarget(id), 'grant');
    await this.prisma.$transaction((tx) =>
      this.choosePermissions(actor, id, permissions, tx),
    );
  }

  private async choosePermissions(
    actor: Actor,
    id: string,
    permissions: EmployeePermission[],
    tx: Tx,
  ) {
    const before = chosenFor(
      await tx.user.findUniqueOrThrow({ where: { id }, select: HELD_SELECT }),
    );
    await tx.user.update({
      where: { id },
      data: { withheldPermissions: withheldFor(permissions) },
    });
    await this.storeGrants(actor, id, permissions.filter(isEmployeeExtra), tx);
    await this.recordPermissions(id, before, permissions, tx);
  }

  /** Makes these the grants of an admin. The caller checks who may do it. */
  async replacePermissions(
    actor: Actor,
    userId: string,
    permissions: GrantablePermission[],
    tx: Tx,
  ) {
    const before = await this.storeGrants(actor, userId, permissions, tx);
    await this.recordPermissions(userId, before, permissions, tx);
  }

  /** Returns what they were before. */
  private async storeGrants(
    actor: Actor,
    userId: string,
    permissions: GrantablePermission[],
    tx: Tx,
  ) {
    const held = await tx.adminPermission.findMany({ where: { userId } });
    const before = held.map((p) => GRANT_TO_PERMISSION[p.permission]);
    const added = permissions.filter((p) => !before.includes(p));
    const removed = before.filter((p) => !permissions.includes(p));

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
    return before;
  }

  private async recordPermissions(
    userId: string,
    before: Permission[],
    after: Permission[],
    tx: Tx,
  ) {
    if (
      before.length === after.length &&
      before.every((p) => after.includes(p))
    )
      return;
    await this.audit.record(
      {
        action: 'user.permissions_changed',
        entityType: 'user',
        entityId: userId,
        before: { permissions: before.toSorted() },
        after: { permissions: after.toSorted() },
      },
      tx,
    );
  }

  /** Another charity looks the same as one that does not exist. */
  private async assertCharityInReach(actor: Actor, charityId: string) {
    const found = await this.prisma.charity.count({
      where: { AND: [{ id: charityId }, charityScope(actor, 'id')] },
    });
    if (!found) throw AppError.notFound('Charity');
  }

  private async findTarget(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, charityId: true, username: true },
    });
    if (!user) throw AppError.notFound('User');
    return user;
  }
}
