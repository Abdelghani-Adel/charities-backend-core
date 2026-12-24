import { z } from 'zod';
import { correctAidSchema } from '../aid/aid.schemas.js';
import { pageParam } from '../common/paging.js';
import {
  amount,
  optionalText,
  nameSearchKey,
  requiredText,
  toLatinDigits,
} from '../common/fields.js';
import {
  IndigentRequestStatus,
  IndigentRequestType,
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
    .replace(/^20(1[0125]\d{8})$/, '0$1') // the country code without its plus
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

const dependentsCount = z.number().int().min(0).max(50);
const monthlyIncome = amount(0, 9_999_999);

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
  dependentsCount: dependentsCount.nullish().transform(orNull),
  occupation: optionalText(100),
  monthlyIncome: monthlyIncome.nullish().transform(orNull),
  healthConditions: optionalText(1000),
  needsDescription: optionalText(2000),
  /** Nobody enters the registry without agreeing to share their data (FR-C10) */
  consentGiven: z.literal(true),
});

/**
 * Changes to a registered person: only the fields that change are sent, and a
 * field left out stays as it is. Phone, area and types may be missing on
 * imported people, but a change can never empty them.
 */
export const changesSchema = z.object({
  nationalId: nationalId.optional(),
  fullName: requiredText(200).optional(),
  phones: phones
    .min(1)
    .max(5)
    .transform((list) => [...new Set(list)])
    .optional(),
  districtId: z.uuid().optional(),
  typeIds: typeIds.min(1).optional(),
  address: optionalText(300),
  // .nullable().optional(), not .nullish().transform(orNull): left out must not mean emptied
  maritalStatus: z.enum(MARITAL_STATUSES).nullable().optional(),
  dependentsCount: dependentsCount.nullable().optional(),
  occupation: optionalText(100),
  monthlyIncome: monthlyIncome.nullable().optional(),
  healthConditions: optionalText(1000),
  needsDescription: optionalText(2000),
  status: z.enum(IndigentStatus).optional(),
});
export type IndigentChanges = z.infer<typeof changesSchema>;

/** A charity asks for changes (FR-C5). Only the platform corrects a National ID, directly. */
export const editRequestSchema = z.object({
  changes: changesSchema.omit({ nationalId: true }),
  reason: requiredText(1000),
});
export type EditRequest = z.infer<typeof editRequestSchema>;
export const newEditRequestSchema = editRequestSchema.extend({
  indigentId: z.uuid(),
});
export type NewEditRequest = z.infer<typeof newEditRequestSchema>;

/** A charity asks to change aid it recorded more than 24 hours ago (FR-D6). */
export const aidRequestSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('aid_correct'),
    changes: correctAidSchema,
    reason: requiredText(500),
  }),
  z.object({ type: z.literal('aid_cancel'), reason: requiredText(500) }),
]);
export type AidRequest = z.infer<typeof aidRequestSchema>;
export const newAidRequestSchema = z
  .object({ aidId: z.uuid() })
  .and(aidRequestSchema);
export type NewAidRequest = z.infer<typeof newAidRequestSchema>;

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

/** Birth date and gender are always read from the National ID. */
function fromNationalId(id: string) {
  const read = readNationalId(id);
  if (!read) throw new Error('Needs a validated National ID');
  return {
    birthDate: new Date(`${read.birthDate}T00:00:00Z`),
    gender: read.gender,
  };
}

/** The database columns for a validated input; types are rows of their own. */
export function toIndigentData(input: IndigentInput) {
  const { typeIds: _, ...columns } = input;
  return {
    ...columns,
    phones: [...new Set(input.phones)],
    searchName: nameSearchKey(input.fullName),
    ...fromNationalId(input.nationalId),
  };
}

/** The same for changes, with the columns that follow from them. */
export function toChangedData(changes: IndigentChanges) {
  const { typeIds: _, ...columns } = changes;
  const { fullName, nationalId } = columns;
  return {
    ...columns,
    ...(fullName && { searchName: nameSearchKey(fullName) }),
    ...(nationalId && fromNationalId(nationalId)),
  };
}

export const lookupSchema = z.object({ nationalId });

export const searchSchema = z.object({
  /** Part of a name, the start of a National ID, or a phone */
  q: z.string().trim().max(200).default(''),
  status: z.enum(IndigentStatus).optional(),
  /** Only people with a confirmed abuse report */
  flagged: z.literal(true).optional(),
  districtId: z.uuid().optional(),
  typeId: z.uuid().optional(),
  /** Only people the caller's own charity has given aid to */
  served: z.boolean().default(false),
  /** Says of each person whether this distribution of the caller's charity has them */
  distributionId: z.uuid().optional(),
  page: pageParam,
});
export type IndigentSearch = z.infer<typeof searchSchema>;

export const requestListSchema = z.object({
  status: z.enum(IndigentRequestStatus).optional(),
  type: z.enum(IndigentRequestType).optional(),
  page: pageParam,
});
export type RequestList = z.infer<typeof requestListSchema>;

export const approveSchema = z.object({ note: optionalText(1000) });
export const refuseSchema = z.object({ note: requiredText(1000) });
