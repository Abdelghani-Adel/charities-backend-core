import { z } from 'zod';
import {
  amount,
  optionalText,
  pastDay,
  requiredText,
} from '../common/fields.js';
import { pageParam, sizeParam } from '../common/paging.js';
import {
  AidVisibility,
  DistributionStatus,
} from '../generated/prisma/enums.js';
import { searchSchema } from '../indigents/indigents.schemas.js';

/** The most people on one distribution's list */
export const MAX_LISTED = 1000;

const orNull = <T>(value: T | null | undefined) => value ?? null;

export const distributionSchema = z.object({
  name: requiredText(120),
  /** The first day; it lasts until it is ended. May have passed: a list kept on paper is entered afterwards */
  date: z.iso
    .date()
    .refine((day) => day >= '2000-01-01' && day <= '2099-12-31'),
  place: optionalText(200).transform(orNull),
  categoryId: z.uuid(),
  /** For each person: EGP or a count, as the category is measured */
  value: amount(0.01, 9_999_999),
  /** All there is to give */
  stock: amount(0, 999_999_999).nullish().transform(orNull),
  description: optionalText(300).transform(orNull),
  visibility: z.enum(AidVisibility),
});
export type DistributionInput = z.infer<typeof distributionSchema>;

export const distributionListSchema = z.object({
  status: z.enum(DistributionStatus).optional(),
  page: pageParam,
  size: sizeParam,
});
export type DistributionList = z.infer<typeof distributionListSchema>;

export const statusSchema = z.object({ status: z.enum(DistributionStatus) });

const indigentIds = z
  .array(z.uuid())
  .min(1)
  .max(MAX_LISTED)
  .transform((ids) => [...new Set(ids)]);
export const chosenSchema = z.object({ indigentIds });
export const reasonSchema = z.object({
  indigentIds,
  reason: requiredText(500),
});

export const matchingSchema = searchSchema.omit({ page: true, size: true });
export type Matching = z.infer<typeof matchingSchema>;

/** "recent": waiting, and they recently received the same */
export const PEOPLE_STATES = ['waiting', 'received', 'recent'] as const;
const state = z.enum(PEOPLE_STATES).optional();
export const peopleSchema = z.object({
  q: z.string().trim().max(200).default(''),
  state,
  page: pageParam,
});
export type PeopleSearch = z.infer<typeof peopleSchema>;
export const sheetSchema = z.object({ state });
export type Sheet = z.infer<typeof sheetSchema>;

export const receiveSchema = z.object({
  /** Answers a warning, as when recording aid */
  reason: optionalText(500),
  /** When they received, if not today: a list kept on paper is entered afterwards */
  day: pastDay.optional(),
});
export type Receive = z.infer<typeof receiveSchema>;
