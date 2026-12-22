import { HttpStatus } from '@nestjs/common';
import { parse } from 'csv-parse/sync';
import { readSheet } from 'read-excel-file/node';
import { AppError, ErrorCode } from '../../common/errors/app-error.js';

export const badFile = (
  reason:
    | 'missing'
    | 'unreadable'
    | 'old_excel'
    | 'missing_columns'
    | 'empty'
    | 'too_many_rows',
) =>
  new AppError(ErrorCode.BAD_FILE, HttpStatus.BAD_REQUEST, `File: ${reason}`, {
    reason,
  });

const startsWith = (file: Buffer, ...bytes: number[]) =>
  bytes.every((byte, i) => file[i] === byte);

/** The first sheet of an .xlsx file, or a CSV, as rows of trimmed text. Told apart by content, not by name. */
export async function readRows(file: Buffer): Promise<string[][]> {
  if (startsWith(file, 0xd0, 0xcf, 0x11, 0xe0)) throw badFile('old_excel');
  try {
    const rows: unknown[][] = startsWith(file, 0x50, 0x4b)
      ? await readSheet(file)
      : readCsv(file);
    return rows.map((row) => row.map(cellText));
  } catch {
    throw badFile('unreadable');
  }
}

function readCsv(file: Buffer): string[][] {
  const text = decode(file);
  // Excel separates with ; where the comma is the decimal mark, and with tabs in "Unicode text"
  const header = text.slice(0, text.search(/[\r\n]|$/));
  const count = (mark: string) => header.split(mark).length;
  const delimiter = [',', ';', '\t'].reduce((a, b) =>
    count(b) > count(a) ? b : a,
  );
  return parse(text, {
    delimiter,
    relax_column_count: true,
    relax_quotes: true,
  });
}

/** UTF-8, or what Excel writes on an Arabic Windows: "CSV" in windows-1256, "Unicode text" in UTF-16. */
function decode(file: Buffer) {
  if (startsWith(file, 0xff, 0xfe))
    return new TextDecoder('utf-16le').decode(file);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(file);
  } catch {
    return new TextDecoder('windows-1256').decode(file);
  }
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text =
    value instanceof Date
      ? value.toISOString().slice(0, 10)
      : String(value as string | number | boolean);
  // Copied text often carries invisible direction marks
  return text.replace(/\u200e|\u200f|[\u202a-\u202e]|\ufeff/g, '').trim();
}
