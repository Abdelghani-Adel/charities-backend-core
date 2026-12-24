import { z } from 'zod';
import { pageParam, sizeParam } from '../common/paging.js';
import {
  amount,
  optionalText,
  pastDay,
  requiredText,
} from '../common/fields.js';
import { AidStatus, AidVisibility } from '../generated/prisma/enums.js';

const aidSchema = z.object({
  categoryId: z.uuid(),
  /** For each person, not a total to split: EGP or a count, as the category is measured */
  value: amount(0.01, 9_999_999),
  description: optionalText(300),
  notes: optionalText(1000),
  aidDate: pastDay,
  visibility: z.enum(AidVisibility),
});

export const recordAidSchema = aidSchema.extend({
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

/** One saved record, whole. Another person is a cancellation and a new record. */
export const correctAidSchema = aidSchema.extend({
  /** Answers a warning, as when recording */
  reason: optionalText(500),
});
export type CorrectAid = z.infer<typeof correctAidSchema>;

export const cancelAidSchema = z.object({ reason: requiredText(500) });

export const historySchema = z.object({
  categoryId: z.uuid().optional(),
  page: pageParam,
});
export type AidHistory = z.infer<typeof historySchema>;

export const aidListSchema = historySchema.extend({
  size: sizeParam,
  month: z
    .string()
    .regex(/^20\d\d-(0[1-9]|1[0-2])$/)
    .optional(),
  visibility: z.enum(AidVisibility).optional(),
  status: z.enum(AidStatus).optional(),
});
export type AidList = z.infer<typeof aidListSchema>;
