import { z } from 'zod';

/** Arabic keyboards type ٠-٩ (or ۰-۹); store and compare plain 0-9. */
export const toLatinDigits = (value: string) =>
  value
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

/** Folds spelling variants people mix when typing Arabic, so search finds either form. */
export const searchKey = (value: string) =>
  toLatinDigits(value)
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '') // vowel marks and stretching
    // Marks that set the direction, unseen in a copied name
    .replace(/\p{Cf}/gu, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();

/** searchKey for people's names: "عبد الله" and "عبدالله" are the same name. */
export const nameSearchKey = (value: string) =>
  searchKey(value).replace(/(^| )عبد (?=\S)/g, '$1عبد');

const PHONE = /^\+?[0-9][0-9 ()-]{4,19}$/;

/** Building blocks shared by request schemas. Optional ones turn '' into null and keep undefined. */
export const requiredText = (max: number) => z.string().trim().min(1).max(max);

export const optionalText = (max: number) =>
  z.string().trim().max(max).nullish().transform(emptyToNull);

/** Money or a count, with as many decimals as the database keeps. More would be rounded unseen. */
export const amount = (min: number, max: number) =>
  z.number().min(min).max(max).multipleOf(0.01);

export const phone = z
  .string()
  .transform((v) => toLatinDigits(v).trim())
  .pipe(z.string().regex(PHONE));

export const optionalEmail = z
  .union([z.literal(''), z.email().max(200)])
  .nullish()
  .transform(emptyToNull);

/** Sign-in names: lower-case Latin letters, digits, dot, dash and underscore. */
export const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{2,49}$/);

const dayInCairo = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
});

/** The calendar day it is in Egypt now (YYYY-MM-DD). */
export const today = () => dayInCairo.format(new Date());

/** A calendar day that has begun in Egypt. The lower bound catches mistyped years. */
export const pastDay = z.iso
  .date()
  .refine((day) => day >= '2000-01-01' && day <= today());

export const idParam = z.uuid();

function emptyToNull(value: string | null | undefined) {
  return value === undefined ? undefined : value || null;
}
