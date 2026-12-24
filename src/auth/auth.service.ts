import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { AppError, ErrorCode } from '../common/errors/app-error.js';
import { RequestContext } from '../common/request-context.js';
import { AppConfig } from '../config/config.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Actor } from './actor.js';
import { PasswordService } from './password.service.js';
import { effectivePermissions } from './permissions.js';
import { SessionService } from './session.service.js';

const invalidCredentials = () =>
  new AppError(
    ErrorCode.INVALID_CREDENTIALS,
    HttpStatus.UNAUTHORIZED,
    'Wrong username or password',
  );

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
  ) {}

  /**
   * Checks credentials and opens a session. Unknown user, wrong password,
   * deactivated account and active lockout all give the same answer.
   */
  async login(rawUsername: string, password: string) {
    const username = rawUsername.trim().toLowerCase();
    const ctx = RequestContext.get();
    const meta = { ip: ctx?.ip ?? null, userAgent: ctx?.userAgent ?? null };
    const user = await this.prisma.user.findUnique({
      where: { username },
      include: { charity: { select: { status: true } } },
    });

    const fail = async (reason: string, userId: string | null) => {
      await this.audit.record({
        action: 'auth.login_failed',
        entityType: 'user',
        entityId: userId,
        actorId: userId,
        after: { username, reason },
      });
      return invalidCredentials();
    };

    if (!user) {
      await this.passwords.verifyAgainstDummy(password);
      throw await fail('unknown_user', null);
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw await fail('locked', user.id);
    }
    if (!(await this.passwords.verify(user.passwordHash, password))) {
      const failures = user.failedLoginCount + 1;
      const lock = failures >= this.config.env.LOGIN_MAX_FAILURES;
      await this.prisma.user.update({
        where: { id: user.id },
        data: lock
          ? {
              failedLoginCount: 0,
              lockedUntil: new Date(
                Date.now() + this.config.env.LOGIN_LOCK_MINUTES * 60_000,
              ),
            }
          : { failedLoginCount: failures },
      });
      throw await fail(
        lock ? 'wrong_password_locked' : 'wrong_password',
        user.id,
      );
    }
    if (!user.isActive) throw await fail('deactivated', user.id);
    if (user.charity && user.charity.status !== 'active') {
      await this.audit.record({
        action: 'auth.login_failed',
        entityType: 'user',
        entityId: user.id,
        actorId: user.id,
        after: { username, reason: 'charity_suspended' },
      });
      throw new AppError(
        ErrorCode.CHARITY_SUSPENDED,
        HttpStatus.FORBIDDEN,
        'Charity is suspended',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          failedLoginCount: 0,
          lockedUntil: null,
          lastLoginAt: new Date(),
        },
      });
      const { token, session } = await this.sessions.create(user.id, meta, tx);
      await this.audit.record(
        {
          action: 'auth.login',
          entityType: 'session',
          entityId: session.id,
          actorId: user.id,
        },
        tx,
      );
      return { token, mustChangePassword: user.mustChangePassword };
    });
  }

  async logout(actor: Actor) {
    await this.prisma.$transaction(async (tx) => {
      await tx.session.deleteMany({ where: { id: actor.sessionId } });
      await this.audit.record(
        {
          action: 'auth.logout',
          entityType: 'session',
          entityId: actor.sessionId,
        },
        tx,
      );
    });
  }

  /** The signed-in user as the web app needs it, with effective permissions. */
  async me(actor: Actor) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: actor.id },
      include: {
        permissions: true,
        charity: {
          select: { id: true, nameAr: true, nameEn: true, status: true },
        },
      },
    });
    return {
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      role: user.role,
      charity: user.charity,
      permissions: [
        ...effectivePermissions(
          user.role,
          user.permissions.map((p) => p.permission),
          user.withheldPermissions,
        ),
      ].sort(),
      mustChangePassword: user.mustChangePassword,
      preferredLanguage: user.preferredLanguage,
    };
  }

  /** Own password change (FR-A4): ends the user's other sessions, keeps this one. */
  async changePassword(
    actor: Actor,
    currentPassword: string,
    newPassword: string,
  ) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: actor.id },
    });
    if (!(await this.passwords.verify(user.passwordHash, currentPassword))) {
      throw invalidCredentials();
    }
    this.passwords.assertAcceptable(newPassword, user.username);
    if (await this.passwords.verify(user.passwordHash, newPassword)) {
      throw new AppError(
        ErrorCode.WEAK_PASSWORD,
        HttpStatus.BAD_REQUEST,
        'Password not accepted',
        {
          reason: 'same_as_current',
        },
      );
    }
    const passwordHash = await this.passwords.hash(newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash, mustChangePassword: false },
      });
      await this.sessions.revokeAllForUser(user.id, tx, actor.sessionId);
      await this.audit.record(
        {
          action: 'auth.password_changed',
          entityType: 'user',
          entityId: user.id,
        },
        tx,
      );
    });
  }
}
