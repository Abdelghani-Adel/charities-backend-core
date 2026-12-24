import {
  AdminPermissionKey,
  EmployeeDefaultKey,
  Role,
} from '../generated/prisma/enums.js';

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
  /** Hands an employee what is otherwise the owner's: EMPLOYEE_GRANTABLE */
  'charity.employees.grant',
  'audit.view',
  'indigents.search',
  /** Charity users only: asks for people to be added or edited */
  'indigents.request',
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
  /** Charity users only: the figures of their own charity */
  'reports.view_own',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Grants as stored in the database → the permission they give. */
export const GRANT_TO_PERMISSION = {
  [AdminPermissionKey.charities_manage]: 'charities.manage',
  [AdminPermissionKey.indigents_review]: 'indigents.review',
  [AdminPermissionKey.abuse_moderate]: 'abuse.moderate',
  [AdminPermissionKey.lists_manage]: 'lists.manage',
  [AdminPermissionKey.reports_view_all]: 'reports.view_all',
  [AdminPermissionKey.users_reset_password]: 'users.reset_password',
  [AdminPermissionKey.audit_view]: 'audit.view',
  [AdminPermissionKey.fundraising_manage]: 'fundraising.manage',
  [AdminPermissionKey.distributions_manage]: 'distributions.manage',
} as const satisfies Record<AdminPermissionKey, Permission>;

export type GrantablePermission =
  (typeof GRANT_TO_PERMISSION)[AdminPermissionKey];

/** Off for an employee until granted. */
const EMPLOYEE_EXTRA = [
  'fundraising.manage',
  'distributions.manage',
] as const satisfies readonly GrantablePermission[];
type EmployeeExtra = (typeof EMPLOYEE_EXTRA)[number];
export const isEmployeeExtra = (p: Permission): p is EmployeeExtra =>
  (EMPLOYEE_EXTRA as readonly Permission[]).includes(p);

/** On for an employee until switched off, as stored → the permission. */
const DEFAULT_TO_PERMISSION = {
  [EmployeeDefaultKey.indigents_search]: 'indigents.search',
  [EmployeeDefaultKey.indigents_request]: 'indigents.request',
  [EmployeeDefaultKey.aid_record]: 'aid.record',
  [EmployeeDefaultKey.abuse_report]: 'abuse.report',
  [EmployeeDefaultKey.fundraising_contribute]: 'fundraising.contribute',
  [EmployeeDefaultKey.reports_view_own]: 'reports.view_own',
} as const satisfies Record<EmployeeDefaultKey, Permission>;
const EMPLOYEE_DEFAULTS = Object.values(DEFAULT_TO_PERMISSION);

/**
 * What an owner, or the super admin, switches on or off for each employee: all
 * the owner has, except the accounts of the charity (user decision).
 */
export const EMPLOYEE_PERMISSIONS = [...EMPLOYEE_DEFAULTS, ...EMPLOYEE_EXTRA];
export type EmployeePermission = (typeof EMPLOYEE_PERMISSIONS)[number];

/** What to store so that an employee has these, and no others. */
export const withheldFor = (permissions: readonly EmployeePermission[]) =>
  Object.values(EmployeeDefaultKey).filter(
    (key) => !permissions.includes(DEFAULT_TO_PERMISSION[key]),
  );

/** Permissions of no use without another: their pages start from it. */
export const requirementOf = (
  permission: EmployeePermission,
): EmployeePermission | null => {
  if (permission === 'indigents.search') return null;
  return permission === 'distributions.manage'
    ? 'aid.record'
    : 'indigents.search';
};

/** What the super admin can hand to an admin: everything else. */
export const ADMIN_GRANTABLE = Object.values(GRANT_TO_PERMISSION).filter(
  (p) => !isEmployeeExtra(p),
);

/** The stored set behind a permission: the reverse of the map above. */
export const grantFor = (permission: GrantablePermission) =>
  Object.values(AdminPermissionKey).find(
    (key) => GRANT_TO_PERMISSION[key] === permission,
  )!;

const CHARITY_OWNER: Permission[] = [
  ...EMPLOYEE_PERMISSIONS,
  'charity.profile.manage',
  'charity.employees.manage',
  'charity.employees.grant',
  // Employees of their own charity only: canActOnUser
  'users.reset_password',
];
/** What only charities do */
const CHARITY_ONLY: Permission[] = [
  'indigents.request',
  'reports.view_own',
  'aid.record',
  'distributions.manage',
  'abuse.report',
  'fundraising.manage',
];
const ADMIN_BASE: Permission[] = ['indigents.search', 'fundraising.contribute'];

/**
 * Everything a user may do, from their role, what was granted to them (admins
 * and employees) and what was switched off for them (employees).
 */
export function effectivePermissions(
  role: Role,
  grants: readonly AdminPermissionKey[] = [],
  withheld: readonly EmployeeDefaultKey[] = [],
): Set<Permission> {
  const granted = grants.map((key) => GRANT_TO_PERMISSION[key]);
  switch (role) {
    case Role.super_admin:
      return new Set(PERMISSIONS.filter((p) => !CHARITY_ONLY.includes(p)));
    case Role.admin: {
      const perms = new Set<Permission>([
        ...ADMIN_BASE,
        ...granted.filter((p) => !isEmployeeExtra(p)),
      ]);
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
      return new Set([
        ...Object.values(EmployeeDefaultKey)
          .filter((key) => !withheld.includes(key))
          .map((key) => DEFAULT_TO_PERMISSION[key]),
        ...granted.filter(isEmployeeExtra),
      ]);
  }
}
