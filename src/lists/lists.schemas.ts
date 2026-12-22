import { z } from 'zod';
import { optionalText, requiredText } from '../common/fields.js';
import { UnitType } from '../generated/prisma/enums.js';

export const listItemSchema = z.object({
  nameAr: requiredText(100),
  nameEn: optionalText(100),
  /** Off: no longer offered, but still shown on the records that have it */
  isActive: z.boolean().default(true),
});

export const aidCategorySchema = listItemSchema.extend({
  unitType: z.enum(UnitType),
  /** The same aid within this many days raises a warning (FR-D5) */
  duplicateWindowDays: z.number().int().min(0).max(3650),
});

export type ListItemInput = z.infer<typeof listItemSchema>;
export type AidCategoryInput = z.infer<typeof aidCategorySchema>;
