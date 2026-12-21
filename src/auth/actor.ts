import type { Role } from '../generated/prisma/enums.js';
import type { Permission } from './permissions.js';

/** Who is making the request. Services take this to check rules and scope queries. */
export interface Actor {
  id: string;
  sessionId: string;
  role: Role;
  /** Set for charity owners and employees, null for platform roles */
  charityId: string | null;
  permissions: ReadonlySet<Permission>;
}

export const isCharityRole = (role: Role) =>
  role === 'charity_owner' || role === 'charity_employee';

export const can = (actor: Actor, permission: Permission) =>
  actor.permissions.has(permission);
