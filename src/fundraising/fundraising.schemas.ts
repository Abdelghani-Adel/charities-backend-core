import { z } from 'zod';
import {
  amount,
  optionalText,
  pastDay,
  requiredText,
} from '../common/fields.js';
import { pageParam, sizeParam } from '../common/paging.js';
import { FundraisingCaseStatus } from '../generated/prisma/enums.js';

export const CASE_TYPES = [
  'medical',
  'housing',
  'education',
  'debts',
  'other',
] as const;

export const caseSchema = z.object({
  title: requiredText(120),
  caseType: z.enum(CASE_TYPES),
  /** EGP */
  targetAmount: amount(1, 99_999_999),
  /** The service refuses a new one in the past */
  deadline: z.iso
    .date()
    .nullish()
    .transform((day) => day ?? null),
  description: requiredText(2000),
});
export type CaseInput = z.infer<typeof caseSchema>;

export const newCaseSchema = caseSchema.extend({ indigentId: z.uuid() });
export type NewCase = z.infer<typeof newCaseSchema>;

export const closeSchema = z.object({
  /** Closed once the need was met, cancelled when the case no longer stands */
  outcome: z.enum(['closed', 'cancelled']),
  note: requiredText(1000),
});
export type Closing = z.infer<typeof closeSchema>;

export const contributionSchema = z.object({
  /** "charity": the user's own. "donor": a person or body outside the platform. */
  source: z.enum(['charity', 'donor']),
  /** The donor, when they agree to be named */
  sourceName: optionalText(120),
  amount: amount(0.01, 99_999_999),
  contributionDate: pastDay,
  notes: optionalText(500),
});
export type NewContribution = z.infer<typeof contributionSchema>;

export const cancelContributionSchema = z.object({ reason: requiredText(500) });

export const caseListSchema = z.object({
  /** "own": only the cases of the caller's charity */
  from: z.enum(['own']).optional(),
  indigentId: z.uuid().optional(),
  status: z.enum(FundraisingCaseStatus).optional(),
  type: z.enum(CASE_TYPES).optional(),
  page: pageParam,
  size: sizeParam,
});
export type CaseList = z.infer<typeof caseListSchema>;
