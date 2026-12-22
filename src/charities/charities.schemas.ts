import { z } from 'zod';
import {
  optionalEmail,
  optionalText,
  phone,
  requiredText,
  toLatinDigits,
} from '../common/fields.js';
import { newUserSchema } from '../users/users.schemas.js';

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
  owner: newUserSchema,
});
export type CreateCharity = z.infer<typeof createCharitySchema>;

export const updateCharitySchema = profile.partial();
export type UpdateCharity = z.infer<typeof updateCharitySchema>;
