import { z } from 'zod';
import { PASSWORD_MAX_LENGTH } from '../auth/password.service.js';
import {
  optionalEmail,
  optionalText,
  phone,
  requiredText,
  toLatinDigits,
  username,
} from '../common/fields.js';

const profile = z.object({
  nameAr: requiredText(200),
  nameEn: optionalText(200),
  /** Ministry of Social Solidarity number, such as 1234/2015 */
  licenseNumber: requiredText(50).transform(toLatinDigits),
  phone,
  email: optionalEmail,
  area: optionalText(100),
  address: optionalText(300),
});

export const createCharitySchema = profile.extend({
  owner: z.object({
    fullName: requiredText(200),
    phone,
    username,
    password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  }),
});
export type CreateCharity = z.infer<typeof createCharitySchema>;

export const updateCharitySchema = profile.partial();
export type UpdateCharity = z.infer<typeof updateCharitySchema>;
