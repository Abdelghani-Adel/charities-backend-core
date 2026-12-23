import { z } from 'zod';
import { pageParam } from '../common/paging.js';
import { periodFields } from '../common/period.js';

export const reportSchema = z.object({
  ...periodFields,
  categoryId: z.uuid().optional(),
});
export type ReportQuery = z.infer<typeof reportSchema>;

/** The period to compare the figures with; both days or neither */
const compared = {
  compareFrom: z.iso.date().optional(),
  compareTo: z.iso.date().optional(),
};

const platformFields = {
  charityId: z.uuid().optional(),
  /** Where the people live, not where the charity is */
  districtId: z.uuid().optional(),
};

/** A column to order by, or "-column" for the highest first. */
const sortBy = <const T extends string>(
  first: `-${T}`,
  columns: readonly T[],
) =>
  z
    .enum(columns.flatMap((one) => [one, `-${one}` as const]))
    .default(first as never);

/** All rows at once, to print. The answer still says how many there are. */
const rowsFields = {
  page: pageParam,
  whole: z.literal('true').optional(),
};

export const charitySummarySchema = reportSchema.extend(compared);
export type CharitySummaryQuery = z.infer<typeof charitySummarySchema>;

export const peopleSchema = reportSchema.extend({
  ...rowsFields,
  sort: sortBy('-times', ['times', 'money', 'lastAid']),
});
export type PeopleQuery = z.infer<typeof peopleSchema>;

export const recordsSchema = reportSchema.extend({
  ...rowsFields,
  sort: sortBy('-aidDate', ['aidDate', 'amount']),
});
export type RecordsQuery = z.infer<typeof recordsSchema>;

export const platformSchema = reportSchema.extend(platformFields);
export type PlatformQuery = z.infer<typeof platformSchema>;

export const platformSummarySchema = platformSchema.extend(compared);
export type PlatformSummaryQuery = z.infer<typeof platformSummarySchema>;

export const duplicatesSchema = platformSchema.extend({
  ...rowsFields,
  sort: sortBy('-charities', ['charities', 'times', 'money', 'lastAid']),
});
export type DuplicatesQuery = z.infer<typeof duplicatesSchema>;
