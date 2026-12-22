import { z } from 'zod';
import { PASSWORD_MAX_LENGTH } from '../auth/password.service.js';
import { phone, requiredText, username } from '../common/fields.js';

/** A new account as typed by whoever creates it; the password is temporary. */
export const newUserSchema = z.object({
  fullName: requiredText(200),
  phone,
  username,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
