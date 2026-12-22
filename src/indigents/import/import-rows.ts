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
  area: ['المنطقة', 'area'],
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
}

/** Checks every filled row below the headings. Unknown columns are ignored. */
export function checkRows(rows: string[][]): CheckedRow[] {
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
    return { row, ...checkRow(text) };
  });
}

function checkRow(text: (field: Field) => string): Omit<CheckedRow, 'row'> {
  const nationalId = toLatinDigits(text('nationalId')).replace(/\s/g, '');
  const fullName = text('fullName');
  const marital = text('maritalStatus');
  const result = importRowSchema.safeParse({
    nationalId,
    fullName,
    phones: text('phones')
      .split(/[/,،;؛\n]/)
      .map((p) => p.trim())
      .filter(Boolean),
    area: text('area'),
    address: text('address'),
    maritalStatus: marital
      ? (MARITAL_WORDS[searchKey(marital)] ?? marital)
      : null,
    dependentsCount: toNumber(text('dependentsCount')),
    occupation: text('occupation'),
    monthlyIncome: toNumber(text('monthlyIncome')),
    healthConditions: text('healthConditions'),
    needsDescription: text('needsDescription'),
  });
  if (result.success)
    return { nationalId, fullName, data: result.data, problems: [] };

  const fields = result.error.issues.map((issue) => issue.path[0] as Field);
  const shortened = /^\d([.,]\d+)?E\+?\d+$/i.test(nationalId);
  return {
    nationalId,
    fullName,
    problems: [...new Set(fields)].map((field) =>
      field === 'nationalId' && shortened ? 'nationalIdShortened' : field,
    ),
  };
}

/** Empty is null; anything else that is not a number becomes NaN, which the schema refuses. */
function toNumber(text: string) {
  if (!text) return null;
  return Number(
    toLatinDigits(text)
      .replace(/٫/g, '.')
      .replace(/[\s,٬]/g, ''),
  );
}
