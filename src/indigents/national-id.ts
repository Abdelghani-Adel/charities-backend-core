import { z } from 'zod';
import { toLatinDigits } from '../common/fields.js';
import type { Gender } from '../generated/prisma/enums.js';

/** Birth governorates as coded in the ID; 88 is born abroad. */
const GOVERNORATES = new Set(
  (
    '01 02 03 04 11 12 13 14 15 16 17 18 19 21 22 23 24 25 26 27 28 29 ' +
    '31 32 33 34 35 88'
  ).split(' '),
);

/**
 * Reads an Egyptian National ID: century (2 = 19xx, 3 = 20xx), birth date
 * YYMMDD, governorate, then a serial whose last digit is odd for males.
 * Null when any part is impossible (FR-C2). The final check digit has no
 * officially published formula, so it is not verified.
 */
export function readNationalId(
  id: string,
): { birthDate: string; gender: Gender } | null {
  const parts = /^([23])(\d\d)(\d\d)(\d\d)(\d\d)\d{3}(\d)\d$/.exec(id);
  if (!parts) return null;
  const [, century, yy, mm, dd, governorate, genderDigit] = parts;
  if (!GOVERNORATES.has(governorate)) return null;

  const birthDate = `${century === '2' ? '19' : '20'}${yy}-${mm}-${dd}`;
  const date = new Date(`${birthDate}T00:00:00Z`);
  const exists =
    !Number.isNaN(date.getTime()) &&
    date.toISOString().startsWith(birthDate) &&
    date.getTime() <= Date.now();
  if (!exists) return null;
  return {
    birthDate,
    gender: Number(genderDigit) % 2 ? 'male' : 'female',
  };
}

export const nationalId = z
  .string()
  .transform((v) => toLatinDigits(v).replace(/\s/g, ''))
  .refine((v) => readNationalId(v) !== null, 'Invalid National ID');
