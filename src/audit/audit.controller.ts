import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import type { Actor } from '../auth/actor.js';
import { CurrentActor, RequirePermission } from '../auth/decorators.js';
import { pageParam, sizeParam } from '../common/paging.js';
import { periodFields } from '../common/period.js';
import { ACTION_GROUPS } from './audit.actions.js';
import { AuditLogService } from './audit-log.service.js';

const listSchema = z.object({
  ...periodFields,
  /** Left out: every change, without the signing in and out */
  group: z.enum(ACTION_GROUPS).optional(),
  actorId: z.uuid().optional(),
  page: pageParam,
  size: sizeParam,
});
export type AuditQuery = z.infer<typeof listSchema>;

@Controller('audit-log')
export class AuditController {
  constructor(private readonly log: AuditLogService) {}

  @RequirePermission('audit.view')
  @Get()
  list(
    @CurrentActor() actor: Actor,
    @Query({ schema: listSchema }) query: AuditQuery,
  ) {
    return this.log.list(actor, query);
  }

  /** Whole, because it only fills the filter by user. */
  @RequirePermission('audit.view')
  @Get('users')
  users() {
    return this.log.users();
  }
}
