import { Injectable } from '@nestjs/common';
import { RequestContext } from '../common/request-context.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import type { AuditAction } from './audit.actions.js';
import { redactForAudit } from './redact.js';

export interface AuditEntry {
  action: AuditAction;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  /** Defaults to the request's actor; pass explicitly for login (no actor yet) */
  actorId?: string | null;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Writes one audit entry. Pass the transaction client of the change being
   * audited, so the entry commits or rolls back with it (FR-H1).
   */
  async record(entry: AuditEntry, tx: Tx | PrismaService = this.prisma) {
    await tx.auditLog.create({ data: toRow(entry) });
  }

  /** The same for a bulk change: one entry per record. */
  async recordMany(entries: AuditEntry[], tx: Tx | PrismaService) {
    await tx.auditLog.createMany({ data: entries.map(toRow) });
  }
}

function toRow(entry: AuditEntry) {
  const ctx = RequestContext.get();
  return {
    actorId:
      entry.actorId !== undefined ? entry.actorId : (ctx?.actor?.id ?? null),
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    before: toJson(entry.before),
    after: toJson(entry.after),
    ip: ctx?.ip ?? null,
    userAgent: ctx?.userAgent ?? null,
    requestId: ctx?.requestId ?? null,
  };
}

function toJson(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined || value === null) return undefined;
  return redactForAudit(value) as Prisma.InputJsonValue;
}
