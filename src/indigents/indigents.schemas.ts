import { z } from 'zod';
import {
  optionalText,
  requiredText,
  searchKey,
  toLatinDigits,
} from '../common/fields.js';
import {
  IndigentRequestStatus,
  IndigentStatus,
} from '../generated/prisma/enums.js';
import { nationalId, readNationalId } from './national-id.js';

export const MARITAL_STATUSES = [
  'single',
  'married',
  'divorced',
  'widowed',
] as const;

/**
 * One spelling per number, so the same phone is recognised on two people:
 * digits only, local form, with the leading zero that spreadsheets drop.
 */
export const normalizePhone = (value: string) =>
  toLatinDigits(value)
    .replace(/[\s()-]/g, '')
    .replace(/^(\+|00)20/, '0')
    .replace(/^0*(1[0125]\d{8})$/, '0$1');

const phones = z.array(
  z
    .string()
    .transform(normalizePhone)
    .pipe(z.string().regex(/^\+?\d{5,15}$/)),
);

const typeIds = z
  .array(z.uuid())
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length);

const orNull = <T>(value: T | null | undefined) => value ?? null;

/** What a charity fills in about a person (FR-C8); birth date and gender come from the ID. */
export const indigentSchema = z.object({
  nationalId,
  fullName: requiredText(200),
  phones: phones.min(1).max(5),
  districtId: z.uuid(),
  typeIds: typeIds.min(1),
  address: optionalText(300),
  maritalStatus: z.enum(MARITAL_STATUSES).nullish().transform(orNull),
  dependentsCount: z.number().int().min(0).max(50).nullish().transform(orNull),
  occupation: optionalText(100),
  monthlyIncome: z.number().min(0).max(9_999_999).nullish().transform(orNull),
  healthConditions: optionalText(1000),
  needsDescription: optionalText(2000),
  /** Nobody enters the registry without agreeing to share their data (FR-C10) */
  consentGiven: z.literal(true),
});

/** A row of an imported list: old lists often lack a phone, an area or a type. */
export const importRowSchema = indigentSchema
  .omit({ consentGiven: true })
  .extend({
    phones: phones.max(5),
    districtId: z.uuid().nullable(),
    typeIds,
  });

export type IndigentInput = Omit<
  z.infer<typeof indigentSchema>,
  'districtId'
> & { districtId: string | null };

/** The database columns for a validated input; types are rows of their own. */
export function toIndigentData(input: IndigentInput) {
  const { typeIds: _, ...columns } = input;
  const read = readNationalId(input.nationalId);
  if (!read) throw new Error('toIndigentData needs a validated National ID');
  return {
    ...columns,
    phones: [...new Set(input.phones)],
    searchName: searchKey(input.fullName),
    birthDate: new Date(`${read.birthDate}T00:00:00Z`),
    gender: read.gender,
  };
}

export const lookupSchema = z.object({ nationalId });

const page = z.coerce.number().int().min(1).max(100_000).default(1);

export const searchSchema = z.object({
  /** Part of a name, the start of a National ID, or a phone */
  q: z.string().trim().max(200).default(''),
  status: z.enum(IndigentStatus).optional(),
  districtId: z.uuid().optional(),
  typeId: z.uuid().optional(),
  /** Only people the caller's own charity has given aid to */
  served: z.boolean().default(false),
  page,
});
export type IndigentSearch = z.infer<typeof searchSchema>;

export const PAGE_SIZE = 25;
export const paging = (n: number) => ({
  skip: (n - 1) * PAGE_SIZE,
  take: PAGE_SIZE,
});

export const requestListSchema = z.object({
  status: z.enum(IndigentRequestStatus).optional(),
  page,
});
export type RequestList = z.infer<typeof requestListSchema>;

export const approveSchema = z.object({ note: optionalText(1000) });
export const refuseSchema = z.object({ note: requiredText(1000) });
