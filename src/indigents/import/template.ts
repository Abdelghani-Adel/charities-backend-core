import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

export const TEMPLATES = join(import.meta.dirname, 'templates');

const PEOPLE = 'xl/worksheets/sheet1.xml';
const LISTS = 'xl/worksheets/sheet3.xml';

const escapeXml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const cell = (column: string, row: number, text: string | undefined) =>
  text === undefined
    ? ''
    : `<c r="${column}${row}" t="inlineStr"><is><t>${escapeXml(text)}</t></is></c>`;

/**
 * Writes the lists into the template's third sheet, columns A (areas) and B
 * (types), and fits the dropdowns of the first sheet to their length.
 */
export async function fillTemplate(districts: string[], types: string[]) {
  const files = unzipSync(
    await readFile(join(TEMPLATES, 'indigents-template.xlsx')),
  );
  const change = (name: string, by: (xml: string) => string) => {
    files[name] = strToU8(by(strFromU8(files[name])));
  };
  const rows = Array.from(
    { length: Math.max(districts.length, types.length) },
    (_, i) =>
      `<row r="${i + 2}">${cell('A', i + 2, districts[i])}${cell('B', i + 2, types[i])}</row>`,
  );
  change(LISTS, (xml) =>
    xml
      .replace(/<dimension [^>]*\/>/, '')
      .replace('</sheetData>', () => `${rows.join('')}</sheetData>`),
  );
  change(PEOPLE, (xml) =>
    xml.replace(/\$([AB])\$2:\$\1\$\d+/g, (_, column: string) => {
      const { length } = column === 'A' ? districts : types;
      return `$${column}$2:$${column}$${Math.max(length, 1) + 1}`;
    }),
  );
  return Buffer.from(zipSync(files));
}
