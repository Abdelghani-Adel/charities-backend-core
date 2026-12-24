import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { type Actor, can } from '../auth/actor.js';
import { AppError } from '../common/errors/app-error.js';
import { searchKey } from '../common/fields.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import type { AidCategoryInput, ListItemInput } from './lists.schemas.js';

/** Table of each list, with its name in the audit log. */
const ENTITY = {
  district: 'district',
  indigentType: 'indigent_type',
  aidCategory: 'aid_category',
} as const;
type List = keyof typeof ENTITY;
type Input = ListItemInput | AidCategoryInput;

/** What the three tables have in common; Prisma has no shared type for them. */
interface ListTable {
  findUnique(args: {
    where: { id: string } | { nameKey: string };
  }): Promise<({ id: string } & Record<string, unknown>) | null>;
  create(args: { data: Input & { nameKey: string } }): Promise<{ id: string }>;
  update(args: {
    where: { id: string };
    data: Input & { nameKey: string };
  }): Promise<unknown>;
}
const table = (tx: Tx, list: List) => tx[list] as unknown as ListTable;

const ITEM = { id: true, nameAr: true, nameEn: true, isActive: true } as const;
const ORDER = { nameAr: 'asc' } as const;

/** Areas, indigent types and aid categories: what the platform's forms offer. */
@Injectable()
export class ListsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Every entry, off ones too. Who manages the lists also sees how much each is used. */
  async all(actor: Actor) {
    const counted = can(actor, 'lists.manage');
    const [districts, indigentTypes, aidCategories] = await Promise.all([
      this.prisma.district.findMany({
        orderBy: ORDER,
        select: {
          ...ITEM,
          _count: counted && { select: { indigents: true, charities: true } },
        },
      }),
      this.prisma.indigentType.findMany({
        orderBy: ORDER,
        select: { ...ITEM, _count: counted && { select: { indigents: true } } },
      }),
      this.prisma.aidCategory.findMany({
        orderBy: ORDER,
        select: {
          ...ITEM,
          unitType: true,
          duplicateWindowDays: true,
          _count: counted && { select: { aid: true } },
        },
      }),
    ]);
    const flat = <T extends { _count?: object }>({ _count, ...item }: T) => ({
      ...item,
      ...(_count && { uses: _count }),
    });
    return {
      districts: districts.map(flat),
      indigentTypes: indigentTypes.map(flat),
      aidCategories: aidCategories.map(flat),
    };
  }

  async create(list: List, input: Input) {
    return this.prisma.$transaction(async (tx) => {
      const nameKey = searchKey(input.nameAr);
      await this.assertNameFree(list, nameKey, null, tx);
      const { id } = await table(tx, list).create({
        data: { ...input, nameKey },
      });
      await this.audit.record(
        {
          action: `${ENTITY[list]}.created`,
          entityType: ENTITY[list],
          entityId: id,
          after: input,
        },
        tx,
      );
      return { id };
    });
  }

  /** Renaming shows everywhere at once: records point at the entry, not at its name. */
  async update(list: List, id: string, input: Input) {
    await this.prisma.$transaction(async (tx) => {
      const current = await table(tx, list).findUnique({ where: { id } });
      if (!current) throw AppError.notFound('Entry');
      const after = Object.fromEntries(
        Object.entries(input).filter(([key, value]) => value !== current[key]),
      );
      const changed = Object.keys(after);
      if (!changed.length) return;

      if ('unitType' in after) await this.assertUnitFree(id, tx);
      const nameKey = searchKey(input.nameAr);
      await this.assertNameFree(list, nameKey, id, tx);
      await table(tx, list).update({
        where: { id },
        data: { ...input, nameKey },
      });
      await this.audit.record(
        {
          action: `${ENTITY[list]}.updated`,
          entityType: ENTITY[list],
          entityId: id,
          before: Object.fromEntries(changed.map((k) => [k, current[k]])),
          after,
        },
        tx,
      );
    });
  }

  /** New choices must be on the lists and switched on. */
  async assertOffered(
    {
      districtId,
      typeIds = [],
    }: { districtId?: string | null; typeIds?: string[] },
    tx: Tx,
  ) {
    const [districts, types] = await Promise.all([
      districtId
        ? tx.district.count({ where: { id: districtId, isActive: true } })
        : 1,
      tx.indigentType.count({
        where: { id: { in: typeIds }, isActive: true },
      }),
    ]);
    if (!districts || types !== typeIds.length)
      throw AppError.conflict('Not offered any more', { field: 'listChoice' });
  }

  /**
   * A distribution's value, and aid when it is corrected, are read in the
   * category's unit: 300 EGP would turn into 300 pieces.
   */
  private async assertUnitFree(categoryId: string, tx: Tx) {
    const used =
      (await tx.aid.count({ where: { categoryId } })) ||
      (await tx.distribution.count({ where: { categoryId } }));
    if (used)
      throw AppError.conflict('Category is in use', { field: 'unitType' });
  }

  private async assertNameFree(
    list: List,
    nameKey: string,
    ownId: string | null,
    tx: Tx,
  ) {
    const taken = await table(tx, list).findUnique({ where: { nameKey } });
    if (taken && taken.id !== ownId)
      throw AppError.conflict('Name is on the list', { field: 'listName' });
  }
}
