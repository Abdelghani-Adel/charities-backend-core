import { AppError } from '../common/errors/app-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { Role } from '../generated/prisma/enums.js';
import { type Actor, can, isCharityRole } from './actor.js';

/**
 * Query filter that keeps charity users inside their own charity.
 * Use on every query over charity-owned rows: `where: { ...charityScope(actor), ... }`.
 */
export function charityScope(
  actor: Actor,
  field = 'charityId',
): Record<string, string> {
  if (!isCharityRole(actor.role)) return {};
  if (!actor.charityId) throw AppError.forbidden();
  return { [field]: actor.charityId };
}

/**
 * The aid a user may know about (FR-D3, FR-D4, BR-3): public aid, their own
 * charity's, and all of it with reports.view_all. Every read of aid that is not
 * limited to the user's own charity must include this, duplicate checks too.
 */
export function visibleAid(actor: Actor): Prisma.AidWhereInput {
  if (can(actor, 'reports.view_all')) return {};
  return {
    OR: [
      { visibility: 'public' },
      ...(actor.charityId ? [{ charityId: actor.charityId }] : []),
    ],
  };
}

/**
 * The abuse reports a user may know about (FR-E2, FR-E3, BR-5): confirmed ones,
 * their own charity's, and all of them with abuse.moderate. Every read of
 * reports must include this.
 */
export function visibleReports(actor: Actor): Prisma.AbuseReportWhereInput {
  if (can(actor, 'abuse.moderate')) return {};
  return {
    OR: [
      { status: 'confirmed' },
      ...(actor.charityId ? [{ charityId: actor.charityId }] : []),
    ],
  };
}

/**
 * The requests a user may know about: their own charity's, or every charity's
 * for a reviewer, except those about private aid the reviewer may not know of
 * (BR-3). Every read of requests must include this.
 */
export function visibleRequests(
  actor: Actor,
): Prisma.IndigentRequestWhereInput {
  // isNot matches requests without aid too; an empty relation filter would not
  const hidden = { NOT: visibleAid(actor) };
  return can(actor, 'reports.view_all')
    ? charityScope(actor)
    : { ...charityScope(actor), aid: { isNot: hidden } };
}

export interface UserTarget {
  id: string;
  role: Role;
  charityId: string | null;
}

export type UserAction =
  | 'edit'
  | 'reset_password'
  | 'deactivate'
  | 'activate'
  /** Change what an employee was granted */
  | 'grant';

/**
 * Who may act on whom (plan: "Who may act on whom"):
 * - only the super admin touches the super admin, who can never be deactivated;
 * - only the super admin manages admins;
 * - admins reset charity users' passwords with users.reset_password, and edit or
 *   (de)activate them with charities.manage;
 * - an owner edits, (de)activates and resets passwords of employees of their own
 *   charity, nothing else;
 * - with charity.employees.grant (owners, the super admin) they also choose what
 *   an employee may do; admins get theirs through /admins;
 * - nobody deactivates themselves.
 */
export function canActOnUser(
  actor: Actor,
  target: UserTarget,
  action: UserAction,
): boolean {
  const self = actor.id === target.id;
  if (self && (action === 'deactivate' || action === 'activate')) return false;
  if (
    action === 'grant' &&
    (target.role !== 'charity_employee' ||
      !can(actor, 'charity.employees.grant'))
  )
    return false;

  if (target.role === 'super_admin') {
    return (
      actor.role === 'super_admin' &&
      action !== 'deactivate' &&
      action !== 'activate'
    );
  }
  if (target.role === 'admin') return actor.role === 'super_admin';

  // target is a charity owner or employee
  if (actor.role === 'super_admin') return true;
  if (actor.role === 'admin') {
    return action === 'reset_password'
      ? can(actor, 'users.reset_password')
      : can(actor, 'charities.manage');
  }
  if (actor.role === 'charity_owner') {
    return (
      target.role === 'charity_employee' &&
      target.charityId !== null &&
      target.charityId === actor.charityId
    );
  }
  return false;
}

/** Throws 404 (not 403) when a charity user targets another charity, so ids cannot be probed. */
export function assertCanActOnUser(
  actor: Actor,
  target: UserTarget,
  action: UserAction,
) {
  if (canActOnUser(actor, target, action)) return;
  if (isCharityRole(actor.role) && target.charityId !== actor.charityId)
    throw AppError.notFound('User');
  throw AppError.forbidden();
}
