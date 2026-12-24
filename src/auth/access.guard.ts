import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppError, ErrorCode } from '../common/errors/app-error.js';
import { RequestContext } from '../common/request-context.js';
import { AppConfig } from '../config/config.module.js';
import type { Actor } from './actor.js';
import {
  ALLOW_PENDING_PASSWORD_CHANGE,
  IS_AUTHENTICATED,
  IS_PUBLIC,
  NOT_ACTIVITY,
  REQUIRED_PERMISSIONS,
} from './decorators.js';
import { effectivePermissions, type Permission } from './permissions.js';
import { SessionService } from './session.service.js';

/**
 * Global guard, three checks in order (plan: request pipeline):
 * 1. session: a live session cookie, else 401;
 * 2. forced password change: only routes marked AllowPendingPasswordChange, else 403;
 * 3. permission: every @RequirePermission held, else 403.
 * A route with no @Public, @Authenticated or @RequirePermission is denied by default.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  private readonly logger = new Logger(AccessGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const meta = <T>(key: string) =>
      this.reflector.getAllAndOverride<T | undefined>(key, targets);
    if (meta<boolean>(IS_PUBLIC)) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const token = (req.cookies as Record<string, string> | undefined)?.[
      this.config.env.SESSION_COOKIE_NAME
    ];
    const session = token
      ? await this.sessions.resolve(token, !meta<boolean>(NOT_ACTIVITY))
      : null;
    if (!session) {
      throw new AppError(
        ErrorCode.UNAUTHENTICATED,
        HttpStatus.UNAUTHORIZED,
        'Sign in required',
      );
    }

    const { user } = session;
    const actor: Actor = {
      id: user.id,
      sessionId: session.id,
      role: user.role,
      charityId: user.charityId,
      permissions: effectivePermissions(
        user.role,
        user.permissions.map((p) => p.permission),
        user.withheldPermissions,
      ),
    };
    req.actor = actor;
    RequestContext.setActor(actor);

    if (
      user.mustChangePassword &&
      !meta<boolean>(ALLOW_PENDING_PASSWORD_CHANGE)
    ) {
      throw new AppError(
        ErrorCode.PASSWORD_CHANGE_REQUIRED,
        HttpStatus.FORBIDDEN,
        'Change your password to continue',
      );
    }

    const required = meta<Permission[]>(REQUIRED_PERMISSIONS);
    if (required?.length) {
      if (required.every((p) => actor.permissions.has(p))) return true;
      throw AppError.forbidden();
    }
    if (meta<boolean>(IS_AUTHENTICATED)) return true;

    this.logger.warn(
      `Denied by default: ${req.method} ${req.path} has no access decorator`,
    );
    throw AppError.forbidden();
  }
}
