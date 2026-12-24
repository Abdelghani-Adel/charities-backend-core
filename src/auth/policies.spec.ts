import { AppError } from '../common/errors/app-error.js';
import type { Role } from '../generated/prisma/enums.js';
import type { Actor } from './actor.js';
import { effectivePermissions } from './permissions.js';
import type { AdminPermissionKey } from '../generated/prisma/enums.js';
import {
  assertCanActOnUser,
  canActOnUser,
  charityScope,
  type UserTarget,
} from './policies.js';

const actor = (
  role: Role,
  charityId: string | null = null,
  grants: AdminPermissionKey[] = [],
  id = 'actor',
): Actor => ({
  id,
  sessionId: 's',
  role,
  charityId,
  permissions: effectivePermissions(role, grants),
});
const target = (
  role: Role,
  charityId: string | null = null,
  id = 'target',
): UserTarget => ({ id, role, charityId });

const superAdmin = actor('super_admin');
const plainAdmin = actor('admin');
const resetAdmin = actor('admin', null, ['users_reset_password']);
const charityAdmin = actor('admin', null, ['charities_manage']);
const ownerA = actor('charity_owner', 'A');
const employeeA = actor('charity_employee', 'A');

describe('canActOnUser', () => {
  it('lets only the super admin act on the super admin, never deactivating', () => {
    expect(
      canActOnUser(superAdmin, target('super_admin', null, 'actor'), 'edit'),
    ).toBe(true);
    expect(
      canActOnUser(
        superAdmin,
        target('super_admin', null, 'actor'),
        'deactivate',
      ),
    ).toBe(false);
    expect(
      canActOnUser(resetAdmin, target('super_admin'), 'reset_password'),
    ).toBe(false);
  });

  it('lets only the super admin manage admins', () => {
    for (const action of ['edit', 'reset_password', 'deactivate'] as const) {
      expect(canActOnUser(superAdmin, target('admin'), action)).toBe(true);
      expect(canActOnUser(resetAdmin, target('admin'), action)).toBe(false);
      expect(canActOnUser(charityAdmin, target('admin'), action)).toBe(false);
    }
  });

  it('lets admins act on charity users only with the matching set', () => {
    expect(
      canActOnUser(resetAdmin, target('charity_owner', 'A'), 'reset_password'),
    ).toBe(true);
    expect(
      canActOnUser(resetAdmin, target('charity_owner', 'A'), 'deactivate'),
    ).toBe(false);
    expect(
      canActOnUser(charityAdmin, target('charity_employee', 'A'), 'deactivate'),
    ).toBe(true);
    expect(
      canActOnUser(
        charityAdmin,
        target('charity_employee', 'A'),
        'reset_password',
      ),
    ).toBe(false);
    expect(
      canActOnUser(plainAdmin, target('charity_employee', 'A'), 'edit'),
    ).toBe(false);
  });

  it('lets an owner manage employees of their own charity only', () => {
    expect(
      canActOnUser(ownerA, target('charity_employee', 'A'), 'deactivate'),
    ).toBe(true);
    expect(canActOnUser(ownerA, target('charity_employee', 'A'), 'edit')).toBe(
      true,
    );
    expect(
      canActOnUser(ownerA, target('charity_employee', 'A'), 'reset_password'),
    ).toBe(true);
    expect(
      canActOnUser(ownerA, target('charity_employee', 'B'), 'reset_password'),
    ).toBe(false);
    expect(
      canActOnUser(ownerA, target('charity_owner', 'A'), 'reset_password'),
    ).toBe(false);
    expect(
      canActOnUser(ownerA, target('charity_employee', 'B'), 'deactivate'),
    ).toBe(false);
    expect(canActOnUser(ownerA, target('charity_owner', 'A'), 'edit')).toBe(
      false,
    );
  });

  it('gives employees no power over users', () => {
    expect(
      canActOnUser(employeeA, target('charity_employee', 'A'), 'edit'),
    ).toBe(false);
  });

  it('lets owners and the super admin choose what an employee may do', () => {
    const employee = target('charity_employee', 'A');
    expect(canActOnUser(ownerA, employee, 'grant')).toBe(true);
    expect(canActOnUser(superAdmin, employee, 'grant')).toBe(true);
    expect(canActOnUser(charityAdmin, employee, 'grant')).toBe(false);
    const trusted = actor('charity_employee', 'A', [
      'fundraising_manage',
      'distributions_manage',
    ]);
    expect(canActOnUser(trusted, employee, 'grant')).toBe(false);
    expect(canActOnUser(ownerA, target('charity_employee', 'B'), 'grant')).toBe(
      false,
    );
    for (const role of ['charity_owner', 'admin', 'super_admin'] as const)
      expect(canActOnUser(superAdmin, target(role, 'A'), 'grant')).toBe(false);
  });

  it('never lets users deactivate themselves', () => {
    expect(
      canActOnUser(superAdmin, target('admin', null, 'actor'), 'deactivate'),
    ).toBe(false);
  });
});

describe('assertCanActOnUser', () => {
  it('answers 404 when a charity user targets another charity', () => {
    try {
      assertCanActOnUser(ownerA, target('charity_employee', 'B'), 'deactivate');
      expect.unreachable();
    } catch (e) {
      expect((e as AppError).code).toBe('NOT_FOUND');
    }
  });

  it('answers 403 otherwise', () => {
    expect(() =>
      assertCanActOnUser(plainAdmin, target('admin'), 'edit'),
    ).toThrow(AppError);
  });
});

describe('charityScope', () => {
  it('filters charity users to their charity and leaves platform roles unfiltered', () => {
    expect(charityScope(ownerA)).toEqual({ charityId: 'A' });
    expect(charityScope(employeeA, 'createdByCharityId')).toEqual({
      createdByCharityId: 'A',
    });
    expect(charityScope(superAdmin)).toEqual({});
  });
});
