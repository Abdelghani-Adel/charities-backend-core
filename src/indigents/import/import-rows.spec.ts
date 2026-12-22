import { checkRows as check, nameLookup } from './import-rows.js';
import { readRows } from './read-sheet.js';

const HEAD = ['الرقم القومي *', 'الاسم الرباعي *', 'الهاتف'];
const ID = '28503123100457';
const [DAHAR, WIDOWS, DEBTORS] = [1, 2, 3].map(
  (n) => `0b9ff1f0-6d0e-4d57-9f0c-00000000000${n}`,
);
const item = (id: string, nameAr: string, nameEn: string | null = null) => ({
  id,
  nameAr,
  nameEn,
});
const checkRows = (rows: string[][]) =>
  check(rows, {
    districts: nameLookup([item(DAHAR, 'الدهار')]),
    types: nameLookup([
      item(WIDOWS, 'أرامل', 'Widows'),
      item(DEBTORS, 'غارمين'),
    ]),
  });
const reasonOf = async (run: () => unknown) => {
  try {
    await run();
  } catch (error) {
    return (error as { details: { reason: string } }).details.reason;
  }
};

describe('reading an imported list', () => {
  it('reads what people type: Arabic digits, word forms, several phones', () => {
    const [row] = checkRows([
      [
        ...HEAD,
        'الحالة الإجتماعية',
        'الدخل الشهري (ج.م)',
        'عدد المعالين',
        'ملاحظات',
      ],
      [
        '٢٨٥٠٣١٢٣١٠٠٤٥٧',
        'منى سعيد',
        '1012345678 / +20 111 234 5678',
        'أرملة',
        '٢,٥٠٠',
        '3',
        'x',
      ],
    ]);
    expect(row).toMatchObject({ row: 2, problems: [] });
    expect(row.data).toMatchObject({
      nationalId: ID,
      phones: ['01012345678', '01112345678'],
      maritalStatus: 'widowed',
      monthlyIncome: 2500,
      dependentsCount: 3,
    });
  });

  it('matches areas and types to the lists, and names those that are missing', () => {
    const rows = checkRows([
      ['الرقم القومي', 'الاسم', 'المنطقة', 'نوع المستفيد'],
      [ID, 'منى', 'حي الدهار', 'widows / غارمين / ارامل'],
      [ID, 'منى', '', ''],
      [ID, 'منى', 'الكوثر', 'أرامل / طلبة'],
    ]);
    expect(rows[0].data).toMatchObject({
      districtId: DAHAR,
      typeIds: [WIDOWS, DEBTORS],
    });
    expect(rows[1].data).toMatchObject({ districtId: null, typeIds: [] });
    expect(rows[2]).toMatchObject({
      problems: ['districtId', 'typeIds'],
      unknown: { districts: ['الكوثر'], types: ['طلبة'] },
    });
  });

  it('names every bad cell and keeps the spreadsheet row number', () => {
    const rows = checkRows([
      [...HEAD, 'عدد المعالين'],
      ['', '', '', ''],
      ['2.85031E+13', 'علي', '', ''],
      ['28513123100457', '', 'abc', 'كثير'],
    ]);
    expect(rows.map((r) => [r.row, r.problems])).toEqual([
      [3, ['nationalIdShortened']],
      [4, ['nationalId', 'fullName', 'phones', 'dependentsCount']],
    ]);
  });

  it('explains a file it cannot use', async () => {
    expect(await reasonOf(() => checkRows([]))).toBe('empty');
    expect(await reasonOf(() => checkRows([HEAD]))).toBe('empty');
    expect(
      await reasonOf(() =>
        checkRows([
          ['a', 'b'],
          [ID, 'x'],
        ]),
      ),
    ).toBe('missing_columns');
    expect(
      await reasonOf(() =>
        checkRows([HEAD, ...Array<string[]>(5001).fill([ID, 'x'])]),
      ),
    ).toBe('too_many_rows');
    expect(await reasonOf(() => readRows(Buffer.from('PK not a zip')))).toBe(
      'unreadable',
    );
    expect(
      await reasonOf(() => readRows(Buffer.from('d0cf11e0a1b1', 'hex'))),
    ).toBe('old_excel');
  });

  it('reads the CSV variants Excel writes', async () => {
    const expected = [
      ['الاسم', 'العنوان'],
      ['علي', 'شارع 1، الدهار'],
    ];
    const comma = 'الاسم,العنوان\r\nعلي,"شارع 1، الدهار"\r\n';
    const semicolon = 'الاسم;العنوان\r\nعلي;شارع 1، الدهار\r\n';
    // "علي" and the rest in windows-1256, as Excel saves on an Arabic Windows
    const table = new Map(
      Array.from({ length: 256 }, (_, i) => [
        new TextDecoder('windows-1256').decode(Uint8Array.of(i)),
        i,
      ]),
    );
    const ansi = Buffer.from(Array.from(semicolon, (c) => table.get(c)!));

    expect(await readRows(Buffer.from('\ufeff' + comma))).toEqual(expected);
    expect(await readRows(ansi)).toEqual(expected);
    expect(
      await readRows(
        Buffer.from('\ufeff' + semicolon.replaceAll(';', '\t'), 'utf16le'),
      ),
    ).toEqual(expected);
  });
});
