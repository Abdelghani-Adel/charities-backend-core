import { z } from 'zod';
import { optionalText } from '../common/fields.js';
import { AidVisibility } from '../generated/prisma/enums.js';

const dayInCairo = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
});

/** A calendar day that has begun in Egypt. The lower bound catches mistyped years. */
const pastDay = z.iso
  .date()
  .refine((day) => day >= '2000-01-01' && day <= dayInCairo.format(new Date()));

export const recordAidSchema = z.object({
  categoryId: z.uuid(),
  /** For each person, not a total to split: EGP or a count, as the category is measured */
  value: z.number().min(0.01).max(9_999_999),
  description: optionalText(300),
  notes: optionalText(1000),
  aidDate: pastDay,
  visibility: z.enum(AidVisibility),
  people: z
    .array(
      z.object({
        indigentId: z.uuid(),
        /** Why to give it although they recently received the same (FR-D5) */
        reason: optionalText(500),
      }),
    )
    .min(1)
    .max(200)
    .refine((p) => new Set(p.map((x) => x.indigentId)).size === p.length),
});
export type RecordAid = z.infer<typeof recordAidSchema>;

const page = z.coerce.number().int().min(1).max(100_000).default(1);

export const historySchema = z.object({
  categoryId: z.uuid().optional(),
  page,
});
export type AidHistory = z.infer<typeof historySchema>;

export const aidListSchema = historySchema.extend({
  month: z
    .string()
    .regex(/^20\d\d-(0[1-9]|1[0-2])$/)
    .optional(),
  visibility: z.enum(AidVisibility).optional(),
});
export type AidList = z.infer<typeof aidListSchema>;
