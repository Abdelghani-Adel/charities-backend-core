/**
 * Ten made-up people for trying the app by hand on a local database.
 * `pnpm db:test-people` adds them, `pnpm db:test-people --remove` takes them out
 * again with the aid, edit requests and abuse reports recorded for them. Their names end in "(تجربة)".
 */
import 'dotenv/config';
import { PrismaClient } from '../src/generated/prisma/client.js';
import {
  indigentSchema,
  toIndigentData,
} from '../src/indigents/indigents.schemas.js';
import { createAdapter } from '../src/prisma/adapter.js';

const url = process.env.DATABASE_URL ?? '';
if (
  process.env.NODE_ENV === 'production' ||
  !['localhost', '127.0.0.1'].includes(new URL(url).hostname)
) {
  throw new Error('Test people belong in a local database only');
}

const prisma = new PrismaClient({ adapter: createAdapter(url) });

/** Birth date and gender digit; the rest of the ID (born abroad, 000…) marks it as made up. */
const id = (birth: string, gender: 1 | 2, serial: number) =>
  `${birth}88000${gender}${serial}`;

const PEOPLE = [
  {
    nationalId: id('2790415', 2, 0),
    fullName: 'فاطمة حسن علي محمود',
    types: ['أرامل', 'فقراء'],
    area: 'الدهار',
    maritalStatus: 'widowed',
    dependentsCount: 4,
    occupation: 'لا تعمل',
    monthlyIncome: 1200,
    healthConditions: 'ضغط',
    needsDescription: 'مصاريف مدارس وإيجار',
  },
  {
    nationalId: id('2850312', 1, 1),
    fullName: 'محمد عبد الله سيد أحمد',
    types: ['غارمين'],
    area: 'السقالة',
    maritalStatus: 'married',
    dependentsCount: 5,
    occupation: 'عامل يومية',
    monthlyIncome: 2500,
    needsDescription: 'سداد أقساط متأخرة',
  },
  {
    nationalId: id('2920701', 2, 2),
    fullName: 'هدى محمود إبراهيم حسين',
    types: ['مطلقات'],
    area: 'السلام',
    maritalStatus: 'divorced',
    dependentsCount: 2,
    occupation: 'خياطة',
    monthlyIncome: 1800,
  },
  {
    nationalId: id('2580920', 1, 3),
    fullName: 'سعيد إبراهيم عبد الرحمن',
    types: ['فقراء'],
    area: 'حفر الباطن',
    maritalStatus: 'married',
    dependentsCount: 1,
    occupation: 'متقاعد',
    monthlyIncome: 1500,
    healthConditions: 'مرض مزمن (سكر)',
    needsDescription: 'علاج شهري',
  },
  {
    nationalId: id('2650918', 2, 4),
    fullName: 'زينب عبد الرحمن السيد',
    types: ['أرامل'],
    area: 'الوفاء والأمل',
    maritalStatus: 'widowed',
    dependentsCount: 0,
    monthlyIncome: 900,
    healthConditions: 'تحتاج جراحة',
  },
  {
    nationalId: id('3010225', 1, 5),
    fullName: 'كريم عادل فؤاد حسن',
    types: ['فقراء'],
    area: 'مبارك 11',
    maritalStatus: 'single',
    dependentsCount: 3,
    occupation: 'عامل توصيل',
    monthlyIncome: 3000,
    needsDescription: 'يعول إخوته الصغار',
  },
  {
    nationalId: id('2880105', 2, 6),
    fullName: 'نادية فتحي محمد عثمان',
    types: ['مطلقات', 'غارمين'],
    area: 'الدهار',
    maritalStatus: 'divorced',
    dependentsCount: 3,
    occupation: 'عاملة نظافة',
    monthlyIncome: 2000,
  },
  {
    nationalId: id('2740630', 1, 7),
    fullName: 'علي حسن مصطفى كامل',
    types: ['غارمين', 'فقراء'],
    area: 'السقالة',
    maritalStatus: 'married',
    dependentsCount: 6,
    occupation: 'صياد',
    monthlyIncome: 2200,
  },
  {
    nationalId: id('2951210', 2, 8),
    fullName: 'أسماء يوسف جابر علي',
    types: ['أرامل'],
    area: 'السلام',
    maritalStatus: 'widowed',
    dependentsCount: 2,
    monthlyIncome: 1000,
    needsDescription: 'ملابس وأغطية للأطفال',
  },
  {
    nationalId: id('2690214', 1, 9),
    fullName: 'محمود رمضان عبد الحميد',
    types: ['فقراء'],
    area: 'حفر الباطن',
    maritalStatus: 'married',
    dependentsCount: 4,
    healthConditions: 'إعاقة حركية',
    needsDescription: 'كرسي متحرك',
  },
];
const ids = { in: PEOPLE.map((p) => p.nationalId) };

async function add() {
  const [districts, types, approver] = await Promise.all([
    prisma.district.findMany(),
    prisma.indigentType.findMany(),
    prisma.user.findFirst({ where: { role: 'super_admin' } }),
  ]);
  const known = new Set(
    (await prisma.indigent.findMany({ where: { nationalId: ids } })).map(
      (row) => row.nationalId,
    ),
  );
  const idOf = (list: { id: string; nameAr: string }[], name: string) => {
    const item = list.find((entry) => entry.nameAr === name);
    if (!item) throw new Error(`"${name}" is not on the lists`);
    return item.id;
  };
  const rows = PEOPLE.map(({ types: names, area, fullName, ...person }, i) =>
    indigentSchema.parse({
      ...person,
      fullName: `${fullName} (تجربة)`,
      phones: [`0100000000${i}`],
      address: `شارع ${i + 1}`,
      districtId: idOf(districts, area),
      typeIds: names.map((name) => idOf(types, name)),
      consentGiven: true,
    }),
  ).filter((row) => !known.has(row.nationalId));

  await prisma.$transaction(
    rows.map((row) =>
      prisma.indigent.create({
        data: {
          ...toIndigentData(row),
          approvedById: approver?.id,
          types: { create: row.typeIds.map((typeId) => ({ typeId })) },
        },
      }),
    ),
  );
  console.log(`Added ${rows.length} test people (${known.size} were there).`);
}

async function remove() {
  const indigent = { nationalId: ids };
  const [, aid, , , , people] = await prisma.$transaction([
    prisma.distributionPerson.deleteMany({ where: { indigent } }),
    prisma.aid.deleteMany({ where: { indigent } }),
    prisma.indigentRequest.deleteMany({ where: { indigent } }),
    prisma.abuseReport.deleteMany({ where: { indigent } }),
    prisma.indigentTypeLink.deleteMany({ where: { indigent } }),
    prisma.indigent.deleteMany({ where: indigent }),
  ]);
  console.log(`Removed ${people.count} test people and ${aid.count} aid.`);
}

try {
  await (process.argv.includes('--remove') ? remove() : add());
} finally {
  await prisma.$disconnect();
}
