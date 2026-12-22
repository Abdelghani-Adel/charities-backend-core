import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor, RequirePermission } from '../auth/decorators.js';
import { idParam } from '../common/fields.js';
import {
  type AidHistory,
  type AidList,
  aidListSchema,
  historySchema,
  type RecordAid,
  recordAidSchema,
} from './aid.schemas.js';
import { AidService } from './aid.service.js';

@Controller()
export class AidController {
  constructor(private readonly aid: AidService) {}

  @RequirePermission('aid.record')
  @Post('aid')
  record(
    @CurrentActor() actor: Actor,
    @Body({ schema: recordAidSchema }) body: RecordAid,
  ) {
    return this.aid.record(actor, body);
  }

  @RequirePermission('aid.record')
  @Get('aid')
  list(
    @CurrentActor() actor: Actor,
    @Query({ schema: aidListSchema }) query: AidList,
  ) {
    return this.aid.list(actor, query);
  }

  @RequirePermission('indigents.search')
  @Get('indigents/:id/aid')
  history(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Query({ schema: historySchema }) query: AidHistory,
  ) {
    return this.aid.history(actor, id, query);
  }
}
