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
  /** Charity users only: the platform itself gives no aid */
  'aid.record',
  /** Prepares and ends the distribution days of the user's own charity; marking people needs aid.record only */
  'distributions.manage',
  /** Charity users only, too */
  'abuse.report',
  'abuse.moderate',
  /** Opens, changes and closes the cases of the user's own charity */
  'fundraising.manage',
  /** Records what anyone gave to a case */
  'fundraising.contribute',
  /** Areas, indigent types and aid categories */
  'lists.manage',
  'reports.view_all',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Admin permission sets as stored in the database → the permission they grant. */
export const ADMIN_GRANT_TO_PERMISSION = {
  [AdminPermissionKey.charities_manage]: 'charities.manage',
  [AdminPermissionKey.indigents_review]: 'indigents.review',
  [AdminPermissionKey.abuse_moderate]: 'abuse.moderate',
  [AdminPermissionKey.lists_manage]: 'lists.manage',
  [AdminPermissionKey.reports_view_all]: 'reports.view_all',
  [AdminPermissionKey.users_reset_password]: 'users.reset_password',
  [AdminPermissionKey.audit_view]: 'audit.view',
} as const satisfies Record<AdminPermissionKey, Permission>;

export type GrantablePermission =
  (typeof ADMIN_GRANT_TO_PERMISSION)[AdminPermissionKey];
export const GRANTABLE_PERMISSIONS = Object.values(ADMIN_GRANT_TO_PERMISSION);

/** The stored set behind a permission: the reverse of the map above. */
export const grantFor = (permission: GrantablePermission) =>
  Object.values(AdminPermissionKey).find(
    (key) => ADMIN_GRANT_TO_PERMISSION[key] === permission,
  )!;

const CHARITY_OWNER: Permission[] = [
  'indigents.search',
  'aid.record',
  'distributions.manage',
  'abuse.report',
  'fundraising.manage',
  'fundraising.contribute',
  'charity.profile.manage',
  'charity.employees.manage',
  // Employees of their own charity only: canActOnUser
  'users.reset_password',
];
const CHARITY_EMPLOYEE: Permission[] = [
  'indigents.search',
  'aid.record',
  'abuse.report',
  'fundraising.contribute',
];
/** What only charities do */
const CHARITY_ONLY: Permission[] = [
  'aid.record',
  'distributions.manage',
  'abuse.report',
  'fundraising.manage',
];
const ADMIN_BASE: Permission[] = ['indigents.search', 'fundraising.contribute'];

/** Everything a user may do, from their role and (for admins) the sets granted to them. */
export function effectivePermissions(
  role: Role,
  adminGrants: readonly AdminPermissionKey[] = [],
): Set<Permission> {
  switch (role) {
    case Role.super_admin:
      return new Set(PERMISSIONS.filter((p) => !CHARITY_ONLY.includes(p)));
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
