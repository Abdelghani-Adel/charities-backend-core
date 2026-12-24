import { z } from 'zod';
import { PASSWORD_MAX_LENGTH } from '../auth/password.service.js';
import { EMPLOYEE_PERMISSIONS, requirementOf } from '../auth/permissions.js';
import { phone, requiredText, username } from '../common/fields.js';

/** A new account as typed by whoever creates it; the password is temporary. */
export const newUserSchema = z.object({
  fullName: requiredText(200),
  phone,
  username,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

const employeePermissions = z
  .array(z.enum(EMPLOYEE_PERMISSIONS))
  .transform((list) => [...new Set(list)])
  .refine(
    (list) =>
      list.every((one) => {
        const needed = requirementOf(one);
        return !needed || list.includes(needed);
      }),
    'A permission needs another that is missing',
  );

/** All that the employee may do; what is left out is switched off. */
export const employeePermissionsSchema = z.object({
  permissions: employeePermissions,
});

/** Left out, the employee starts with the usual permissions. */
export const newEmployeeSchema = newUserSchema.extend({
  permissions: employeePermissions.optional(),
});
