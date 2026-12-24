import type { AdminPermissionKey } from '../generated/prisma/enums.js';
import {
  EMPLOYEE_GRANTABLE,
  effectivePermissions,
  type Permission,
} from './permissions.js';

/**
 * The permission matrix from documentations/02-roles-permissions.md, as far as
 * the current catalogue goes. "grant" = admin holds it only with that set.
 */
const matrix: Array<
  [
    Permission,
    {
      super: boolean;
      admin: boolean | 'grant';
      owner: boolean;
      employee: boolean;
    },
  ]
> = [
  [
    'admins.manage',
    { super: true, admin: false, owner: false, employee: false },
  ],
  [
    'charities.manage',
    { super: true, admin: 'grant', owner: false, employee: false },
  ],
  [
    'users.reset_password',
    { super: true, admin: 'grant', owner: true, employee: false },
  ],
  [
    'charity.profile.manage',
    { super: true, admin: 'grant', owner: true, employee: false },
  ],
  [
    'charity.employees.manage',
    { super: true, admin: 'grant', owner: true, employee: false },
  ],
  [
    'charity.employees.grant',
    { super: true, admin: false, owner: true, employee: false },
  ],
  [
    'audit.view',
    { super: true, admin: 'grant', owner: false, employee: false },
  ],
  [
    'indigents.search',
    { super: true, admin: true, owner: true, employee: true },
  ],
  [
    'indigents.review',
    { super: true, admin: 'grant', owner: false, employee: false },
  ],
  [
    'indigents.import',
    { super: true, admin: false, owner: false, employee: false },
  ],
  ['aid.record', { super: false, admin: false, owner: true, employee: true }],
  ['abuse.report', { super: false, admin: false, owner: true, employee: true }],
  [
    'abuse.moderate',
    { super: true, admin: 'grant', owner: false, employee: false },
  ],
  [
    'fundraising.manage',
    { super: false, admin: false, owner: true, employee: false },
  ],
  [
    'fundraising.contribute',
    { super: true, admin: true, owner: true, employee: true },
  ],
  [
    'lists.manage',
    { super: true, admin: 'grant', owner: false, employee: false },
  ],
  [
    'reports.view_all',
    { super: true, admin: 'grant', owner: false, employee: false },
  ],
];

describe('effectivePermissions', () => {
  const none = effectivePermissions('admin', []);
  const all = effectivePermissions('admin', [
    'charities_manage',
    'indigents_review',
    'abuse_moderate',
    'lists_manage',
    'reports_view_all',
    'users_reset_password',
    'audit_view',
  ]);

  it.each(matrix)('%s follows the matrix', (permission, who) => {
    expect(effectivePermissions('super_admin').has(permission)).toBe(who.super);
    expect(effectivePermissions('charity_owner').has(permission)).toBe(
      who.owner,
    );
    expect(effectivePermissions('charity_employee').has(permission)).toBe(
      who.employee,
    );
    expect(none.has(permission)).toBe(who.admin === true);
    expect(all.has(permission)).toBe(who.admin !== false);
  });

  it('gives charity profile and staff management only with charities.manage', () => {
    const perms = effectivePermissions('admin', ['users_reset_password']);
    expect(perms.has('charity.employees.manage')).toBe(false);
    expect(
      effectivePermissions('admin', ['charities_manage']).has(
        'charity.employees.manage',
      ),
    ).toBe(true);
  });

  it('adds to an employee only what an owner may hand over', () => {
    const extra = (grants: AdminPermissionKey[]) =>
      [...effectivePermissions('charity_employee', grants)].filter(
        (p) => !effectivePermissions('charity_employee').has(p),
      );
    expect(extra(['fundraising_manage'])).toEqual(['fundraising.manage']);
    expect(extra(['distributions_manage'])).toEqual(['distributions.manage']);
    expect(extra(['users_reset_password', 'charities_manage'])).toEqual([]);
  });

  it('leaves an owner nothing else to hand over but the accounts', () => {
    const employee = effectivePermissions('charity_employee');
    const ownerOnly = [...effectivePermissions('charity_owner')].filter(
      (p) => !employee.has(p),
    );
    expect(ownerOnly.toSorted()).toEqual(
      [
        ...EMPLOYEE_GRANTABLE,
        'charity.employees.grant',
        'charity.employees.manage',
        // No page or endpoint uses it yet
        'charity.profile.manage',
        'users.reset_password',
      ].toSorted(),
    );
  });

  it('ignores employee grants for admins', () => {
    expect(
      effectivePermissions('admin', ['fundraising_manage']).has(
        'fundraising.manage',
      ),
    ).toBe(false);
  });

  it('ignores admin grants for non-admin roles', () => {
    expect(
      effectivePermissions('charity_owner', ['audit_view']).has('audit.view'),
    ).toBe(false);
  });
});
