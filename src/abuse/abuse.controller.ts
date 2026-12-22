import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor, RequirePermission } from '../auth/decorators.js';
import { idParam } from '../common/fields.js';
import {
  clearFlagSchema,
  confirmSchema,
  type NewReport,
  newReportSchema,
  rejectSchema,
  type ReportList,
  reportListSchema,
} from './abuse.schemas.js';
import { AbuseService } from './abuse.service.js';

@Controller('abuse-reports')
export class AbuseController {
  constructor(private readonly abuse: AbuseService) {}

  @RequirePermission('abuse.report')
  @Post()
  submit(
    @CurrentActor() actor: Actor,
    @Body({ schema: newReportSchema }) body: NewReport,
  ) {
    return this.abuse.submit(actor, body);
  }

  /** For everyone who sees the registry; the service leaves out what they may not know of. */
  @RequirePermission('indigents.search')
  @Get()
  list(
    @CurrentActor() actor: Actor,
    @Query({ schema: reportListSchema }) query: ReportList,
  ) {
    return this.abuse.list(actor, query);
  }

  @RequirePermission('abuse.moderate')
  @Get(':id')
  get(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
  ) {
    return this.abuse.get(actor, id);
  }

  @RequirePermission('abuse.moderate')
  @Post(':id/confirm')
  @HttpCode(204)
  async confirm(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: confirmSchema }) body: { note?: string | null },
  ) {
    await this.abuse.decide(actor, id, 'confirmed', body.note);
  }

  @RequirePermission('abuse.moderate')
  @Post(':id/reject')
  @HttpCode(204)
  async reject(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: rejectSchema }) body: { note: string },
  ) {
    await this.abuse.decide(actor, id, 'rejected', body.note);
  }

  /** For a report confirmed by mistake: it is hidden from other charities again. */
  @RequirePermission('abuse.moderate')
  @Post(':id/withdraw')
  @HttpCode(204)
  async withdraw(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: rejectSchema }) body: { note: string },
  ) {
    await this.abuse.withdraw(actor, id, body.note);
  }
}

@Controller('indigents')
export class FlagsController {
  constructor(private readonly abuse: AbuseService) {}

  @RequirePermission('abuse.moderate')
  @Post(':id/clear-flag')
  @HttpCode(204)
  async clear(
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: clearFlagSchema }) body: { reason: string },
  ) {
    await this.abuse.clearFlag(id, body.reason);
  }
}
