import { AdminPermissionKey, Role } from '../generated/prisma/enums.js';

/**
 * The permission catalogue: the single place that says who may do what.
 * Matches documentations/02-roles-permissions.md. Later sprints add rows.
 */
export const PERMISSIONS = [
  'admins.manage',
  'charities.manage',
  'users.reset_password',
  'charity.profile.manage',
  'charity.employees.manage',
  'audit.view',
  'indigents.search',
  'indigents.review',
  /** Super admin only: adds a whole list without a request per person */
  'indigents.import',
  'abuse.moderate',
  'categories.manage',
  'reports.view_all',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Admin permission sets as stored in the database → the permission they grant. */
export const ADMIN_GRANT_TO_PERMISSION: Record<AdminPermissionKey, Permission> =
  {
    [AdminPermissionKey.charities_manage]: 'charities.manage',
    [AdminPermissionKey.indigents_review]: 'indigents.review',
    [AdminPermissionKey.abuse_moderate]: 'abuse.moderate',
    [AdminPermissionKey.categories_manage]: 'categories.manage',
    [AdminPermissionKey.reports_view_all]: 'reports.view_all',
    [AdminPermissionKey.users_reset_password]: 'users.reset_password',
    [AdminPermissionKey.audit_view]: 'audit.view',
  };

const CHARITY_OWNER: Permission[] = [
  'indigents.search',
  'charity.profile.manage',
  'charity.employees.manage',
  // Employees of their own charity only: canActOnUser
  'users.reset_password',
];
const CHARITY_EMPLOYEE: Permission[] = ['indigents.search'];
const ADMIN_BASE: Permission[] = ['indigents.search'];

/** Everything a user may do, from their role and (for admins) the sets granted to them. */
export function effectivePermissions(
  role: Role,
  adminGrants: readonly AdminPermissionKey[] = [],
): Set<Permission> {
  switch (role) {
    case Role.super_admin:
      return new Set(PERMISSIONS);
    case Role.admin: {
      const granted = adminGrants.map((g) => ADMIN_GRANT_TO_PERMISSION[g]);
      const perms = new Set<Permission>([...ADMIN_BASE, ...granted]);
      // Managing charities includes their profile and their staff.
      if (perms.has('charities.manage')) {
        perms.add('charity.profile.manage');
        perms.add('charity.employees.manage');
      }
      return perms;
    }
    case Role.charity_owner:
      return new Set(CHARITY_OWNER);
    case Role.charity_employee:
      return new Set(CHARITY_EMPLOYEE);
  }
}
