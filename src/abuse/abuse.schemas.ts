import { z } from 'zod';
import { optionalText, pastDay, requiredText } from '../common/fields.js';
import { pageParam, sizeParam } from '../common/paging.js';
import { AbuseReportStatus } from '../generated/prisma/enums.js';

export const REPORT_TYPES = [
  'duplicate_aid',
  'false_information',
  'selling_aid',
  'aggression',
  'other',
] as const;

export const newReportSchema = z.object({
  indigentId: z.uuid(),
  type: z.enum(REPORT_TYPES),
  description: requiredText(2000),
  /** When it happened, if known */
  incidentDate: pastDay.nullish().transform((day) => day ?? null),
});
export type NewReport = z.infer<typeof newReportSchema>;

export const reportListSchema = z.object({
  /** "own": only what the caller's charity reported */
  from: z.enum(['own']).optional(),
  indigentId: z.uuid().optional(),
  status: z.enum(AbuseReportStatus).optional(),
  type: z.enum(REPORT_TYPES).optional(),
  page: pageParam,
  size: sizeParam,
});
export type ReportList = z.infer<typeof reportListSchema>;

export const confirmSchema = z.object({ note: optionalText(1000) });
export const rejectSchema = z.object({ note: requiredText(1000) });
export const clearFlagSchema = z.object({ reason: requiredText(1000) });
