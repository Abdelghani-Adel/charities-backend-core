import { Injectable } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import type { Actor } from '../../auth/actor.js';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { toIndigentData } from '../indigents.schemas.js';
import {
  type CheckedRow,
  checkRows,
  type ImportRow,
  nameLookup,
  type Problem,
} from './import-rows.js';
import { readRows } from './read-sheet.js';
import { fillTemplate } from './template.js';

/** Keeps one INSERT below PostgreSQL's limit on parameters. */
const BATCH = 500;

export interface SkippedRow {
  row: number;
  nationalId: string;
  fullName: string;
  /** repeated: the same ID is higher up in the file */
  reason: 'invalid' | 'repeated' | 'registered' | 'pending';
  problems: Problem[];
}

@Injectable()
export class ImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** The Excel template, offering the areas and types on the lists today. */
  async template() {
    const { districts, types } = await this.offered();
    return fillTemplate(
      districts.map((d) => d.nameAr),
      types.map((t) => t.nameAr),
    );
  }

  /** What importing this file would do. Changes nothing. */
  async check(file: Buffer) {
    const { accepted, ...report } = await this.sort(file);
    return { accepted: accepted.length, ...report };
  }

  /**
   * Adds the new people of the file straight to the registry (FR-C11, FR-C12).
   * Rows that cannot be added are reported and never overwrite anyone.
   */
  async run(actor: Actor, file: Buffer, charityId: string | null) {
    if (
      charityId &&
      !(await this.prisma.charity.findUnique({ where: { id: charityId } }))
    )
      throw AppError.notFound('Charity');

    const { accepted, ...report } = await this.sort(file);
    const added = await this.prisma.$transaction(
      async (tx) => {
        let count = 0;
        for (let i = 0; i < accepted.length; i += BATCH) {
          const batch = accepted.slice(i, i + BATCH);
          const created = await tx.indigent.createManyAndReturn({
            data: batch.map((row) => ({
              ...toIndigentData({ ...row, consentGiven: true }),
              createdByCharityId: charityId,
              approvedById: actor.id,
            })),
            // Someone may have been added since the check above
            skipDuplicates: true,
            select: { id: true, nationalId: true },
          });
          const byId = new Map(batch.map((row) => [row.nationalId, row]));
          await tx.indigentTypeLink.createMany({
            data: created.flatMap(({ id, nationalId }) =>
              byId
                .get(nationalId)!
                .typeIds.map((typeId) => ({ indigentId: id, typeId })),
            ),
          });
          await this.audit.recordMany(
            created.map(({ id, nationalId }) => ({
              action: 'indigent.created',
              entityType: 'indigent',
              entityId: id,
              after: { ...byId.get(nationalId), source: 'import' },
            })),
            tx,
          );
          count += created.length;
        }
        return count;
      },
      { timeout: 60_000 },
    );
    return { accepted: added, ...report };
  }

  private async offered() {
    const query = {
      where: { isActive: true },
      orderBy: { nameAr: 'asc' },
    } as const;
    const [districts, types] = await Promise.all([
      this.prisma.district.findMany(query),
      this.prisma.indigentType.findMany(query),
    ]);
    return { districts, types };
  }

  private async sort(file: Buffer) {
    const { districts, types } = await this.offered();
    const rows = checkRows(await readRows(file), {
      districts: nameLookup(districts),
      types: nameLookup(types),
    });
    const ids = rows.filter((r) => r.data).map((r) => r.nationalId);
    const [registered, pending] = await Promise.all([
      this.prisma.indigent.findMany({
        where: { nationalId: { in: ids } },
        select: { nationalId: true },
      }),
      this.prisma.indigentRequest.findMany({
        where: { type: 'add', status: 'pending', nationalId: { in: ids } },
        select: { nationalId: true },
      }),
    ]);
    const isRegistered = new Set(registered.map((r) => r.nationalId));
    const isPending = new Set(pending.map((r) => r.nationalId));

    const seen = new Set<string>();
    const reasonFor = (r: CheckedRow): SkippedRow['reason'] | null => {
      if (!r.data) return 'invalid';
      if (isRegistered.has(r.nationalId)) return 'registered';
      if (isPending.has(r.nationalId)) return 'pending';
      return seen.has(r.nationalId) ? 'repeated' : null;
    };
    const accepted: ImportRow[] = [];
    const skipped: SkippedRow[] = [];
    for (const checked of rows) {
      const { data, unknown: _, ...row } = checked;
      const reason = reasonFor(checked);
      if (reason) skipped.push({ ...row, reason });
      else accepted.push(data!);
      if (data) seen.add(row.nationalId);
    }
    const names = (list: 'districts' | 'types') => [
      ...new Set(rows.flatMap((r) => r.unknown[list])),
    ];
    return {
      accepted,
      skipped,
      unknown: { districts: names('districts'), types: names('types') },
    };
  }
}
