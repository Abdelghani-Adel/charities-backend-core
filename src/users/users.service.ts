import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { PasswordService } from '../auth/password.service.js';
import { assertCanActOnUser } from '../auth/policies.js';
import { SessionService } from '../auth/session.service.js';
import { AppError } from '../common/errors/app-error.js';
import type { Role } from '../generated/prisma/enums.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';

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

  private async findTarget(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, charityId: true, username: true },
    });
    if (!user) throw AppError.notFound('User');
    return user;
  }
}
