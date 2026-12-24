import type { z } from 'zod';
import { searchKey, toLatinDigits } from '../../common/fields.js';
import {
  importRowSchema,
  type MARITAL_STATUSES,
} from '../indigents.schemas.js';
import { badFile } from './read-sheet.js';

export const MAX_ROWS = 5000;

export type ImportRow = z.infer<typeof importRowSchema>;
type Field = keyof ImportRow;

/** Accepted headings per column; the first is the template's. */
const HEADINGS: Record<Field, string[]> = {
  nationalId: ['الرقم القومي', 'رقم قومي', 'national id'],
  fullName: ['الاسم الرباعي', 'الاسم', 'الاسم بالكامل', 'full name', 'name'],
  phones: ['الهاتف', 'رقم الهاتف', 'التليفون', 'الموبايل', 'phone', 'phones'],
  districtId: ['المنطقة', 'الحي', 'area', 'district'],
  typeIds: ['نوع المستفيد', 'الفئة', 'التصنيف', 'type', 'types'],
  address: ['العنوان', 'العنوان التفصيلي', 'address'],
  maritalStatus: ['الحالة الاجتماعية', 'marital status'],
  dependentsCount: ['عدد المعالين', 'dependents'],
  occupation: ['الوظيفة', 'occupation', 'job'],
  monthlyIncome: ['الدخل الشهري', 'monthly income'],
  healthConditions: ['الحالة الصحية', 'health'],
  needsDescription: ['الاحتياجات', 'needs'],
};

/** "الدخل الشهري (ج.م) *" and "الدخل الشهري" are the same heading. */
const headingKey = (text: string) =>
  searchKey(text.replace(/\([^)]*\)|\*/g, ' '));

const FIELD_BY_HEADING = new Map(
  (Object.keys(HEADINGS) as Field[]).flatMap((field) =>
    HEADINGS[field].map((h) => [headingKey(h), field] as const),
  ),
);

const MARITAL_WORDS: Record<string, (typeof MARITAL_STATUSES)[number]> = {
  اعزب: 'single',
  عزباء: 'single',
  انسه: 'single',
  single: 'single',
  متزوج: 'married',
  متزوجه: 'married',
  married: 'married',
  مطلق: 'divorced',
  مطلقه: 'divorced',
  divorced: 'divorced',
  ارمل: 'widowed',
  ارمله: 'widowed',
  widowed: 'widowed',
};

/** Ids of the areas and types on offer, from nameLookup. */
export interface Choices {
  districts: Map<string, string>;
  types: Map<string, string>;
}

/** "حي الدهار" and "الدهار" are the same area. */
const withoutPrefix = (key: string) => key.replace(/^(حي|منطقه) /, '');

export function nameLookup(
  items: { id: string; nameAr: string; nameEn: string | null }[],
) {
  const names = items.flatMap(({ id, nameAr, nameEn }) =>
    [nameAr, nameEn ?? '']
      .filter(Boolean)
      .map((n) => ({ id, key: searchKey(n) })),
  );
  // Exact names come last, so they win over a match without the prefix
  return new Map([
    ...names.map(({ id, key }) => [withoutPrefix(key), id] as const),
    ...names.map(({ id, key }) => [key, id] as const),
  ]);
}

const find = (names: Map<string, string>, text: string) => {
  const key = searchKey(text);
  return names.get(key) ?? names.get(withoutPrefix(key));
};

const NOT_LISTED = 'not listed';

/** Several values in one cell */
const split = (text: string) =>
  text
    .split(/[/,،;؛\n]/)
    .map((part) => part.trim())
    .filter(Boolean);

/** Why a cell was refused: the field, or an ID that Excel cut to 2.85E+13. */
export type Problem = Field | 'nationalIdShortened';

export interface CheckedRow {
  /** As numbered in the spreadsheet */
  row: number;
  nationalId: string;
  fullName: string;
  /** Left out when there are problems */
  data?: ImportRow;
  problems: Problem[];
  /** Names that are not on the lists, so that they can be added or corrected */
  unknown: { districts: string[]; types: string[] };
}

/** Checks every filled row below the headings. Unknown columns are ignored. */
export function checkRows(rows: string[][], choices: Choices): CheckedRow[] {
  const top = rows.findIndex((row) => row.some(Boolean));
  if (top < 0) throw badFile('empty');
  const columns = new Map<Field, number>();
  rows[top].forEach((heading, i) => {
    const field = FIELD_BY_HEADING.get(headingKey(heading));
    if (field && !columns.has(field)) columns.set(field, i);
  });
  if (!columns.has('nationalId') || !columns.has('fullName'))
    throw badFile('missing_columns');

  const filled = rows
    .map((cells, i) => ({ cells, row: i + 1 }))
    .slice(top + 1)
    .filter(({ cells }) => cells.some(Boolean));
  if (!filled.length) throw badFile('empty');
  if (filled.length > MAX_ROWS) throw badFile('too_many_rows');

  return filled.map(({ cells, row }) => {
    const text = (field: Field) => cells[columns.get(field) ?? -1] ?? '';
    return { row, ...checkRow(text, choices) };
  });
}

function checkRow(
  text: (field: Field) => string,
  choices: Choices,
): Omit<CheckedRow, 'row'> {
  const nationalId = toLatinDigits(text('nationalId')).replace(/\s/g, '');
  const fullName = text('fullName');
  const marital = text('maritalStatus');
  const area = text('districtId');
  // The schema refuses NOT_LISTED, since it is no id
  const districtId = area
    ? (find(choices.districts, area) ?? NOT_LISTED)
    : null;
  const types = split(text('typeIds')).map((name) => ({
    name,
    id: find(choices.types, name) ?? NOT_LISTED,
  }));
  const unknown = {
    districts: districtId === NOT_LISTED ? [area] : [],
    types: types.filter((t) => t.id === NOT_LISTED).map((t) => t.name),
  };
  const result = importRowSchema.safeParse({
    nationalId,
    fullName,
    phones: split(text('phones')),
    districtId,
    typeIds: [...new Set(types.map((t) => t.id))],
    address: text('address'),
    maritalStatus: marital
      ? (MARITAL_WORDS[searchKey(marital)] ?? marital)
      : null,
    dependentsCount: toNumber(text('dependentsCount')),
    occupation: text('occupation'),
    monthlyIncome: rounded(toNumber(text('monthlyIncome'))),
    healthConditions: text('healthConditions'),
    needsDescription: text('needsDescription'),
  });
  if (result.success)
    return { nationalId, fullName, data: result.data, problems: [], unknown };

  const fields = result.error.issues.map((issue) => issue.path[0] as Field);
  const shortened = /^\d([.,]\d+)?E\+?\d+$/i.test(nationalId);
  return {
    nationalId,
    fullName,
    unknown,
    problems: [...new Set(fields)].map((field) =>
      field === 'nationalId' && shortened ? 'nationalIdShortened' : field,
    ),
  };
}

/** A calculated cell can hold more decimals than money has. */
const rounded = (value: number | null) =>
  value && Math.round(value * 100) / 100;

/** Empty is null; anything else that is not a number becomes NaN, which the schema refuses. */
function toNumber(text: string) {
  if (!text) return null;
  return Number(
    toLatinDigits(text)
      .replace(/٫/g, '.')
      .replace(/[\s,٬]/g, ''),
  );
}
