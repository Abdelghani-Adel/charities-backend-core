import {
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import type { Request } from 'express';
import type { Actor } from './actor.js';
import type { Permission } from './permissions.js';

export const IS_PUBLIC = 'auth:public';
export const IS_AUTHENTICATED = 'auth:authenticated';
export const ALLOW_PENDING_PASSWORD_CHANGE = 'auth:allowPendingPasswordChange';
export const NOT_ACTIVITY = 'auth:notActivity';
export const REQUIRED_PERMISSIONS = 'auth:permissions';

/** No session needed (login, health). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Any signed-in user; use only when no permission fits (e.g. /auth/me). */
export const Authenticated = () => SetMetadata(IS_AUTHENTICATED, true);

/** Reachable while the user still has to change their password (FR-A4). */
export const AllowPendingPasswordChange = () =>
  SetMetadata(ALLOW_PENDING_PASSWORD_CHANGE, true);

/** Asked by the web app on a timer: does not keep an idle session alive. */
export const NotActivity = () => SetMetadata(NOT_ACTIVITY, true);

/** Caller must hold every listed permission. */
export const RequirePermission = (...permissions: Permission[]) =>
  SetMetadata(REQUIRED_PERMISSIONS, permissions);

/** The signed-in Actor, as set by the access guard. */
export const CurrentActor = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Actor => {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.actor)
      throw new Error('CurrentActor used on a route without a session');
    return req.actor;
  },
);

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by AccessGuard on routes that require a session */
      actor?: Actor;
    }
  }
}
