import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor, RequirePermission } from '../auth/decorators.js';
import { idParam } from '../common/fields.js';
import {
  approveSchema,
  type IndigentInput,
  indigentSchema,
  refuseSchema,
  type RequestList,
  requestListSchema,
} from './indigents.schemas.js';
import { RequestsService } from './requests.service.js';

/** Charities send and follow requests; reviewers decide them. The service scopes each side. */
@RequirePermission('indigents.search')
@Controller('indigent-requests')
export class RequestsController {
  constructor(private readonly requests: RequestsService) {}

  @Get()
  list(
    @CurrentActor() actor: Actor,
    @Query({ schema: requestListSchema }) query: RequestList,
  ) {
    return this.requests.list(actor, query);
  }

  @Get(':id')
  get(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
  ) {
    return this.requests.get(actor, id);
  }

  @Post()
  submit(
    @CurrentActor() actor: Actor,
    @Body({ schema: indigentSchema }) body: IndigentInput,
  ) {
    return this.requests.submit(actor, body);
  }

  @Put(':id')
  @HttpCode(204)
  async resubmit(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: indigentSchema }) body: IndigentInput,
  ) {
    await this.requests.resubmit(actor, id, body);
  }

  @RequirePermission('indigents.review')
  @Post(':id/approve')
  @HttpCode(200)
  approve(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: approveSchema }) body: { note?: string | null },
  ) {
    return this.requests.approve(actor, id, body.note);
  }

  @RequirePermission('indigents.review')
  @Post(':id/reject')
  @HttpCode(204)
  async reject(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: refuseSchema }) body: { note: string },
  ) {
    await this.requests.refuse(actor, id, 'rejected', body.note);
  }

  @RequirePermission('indigents.review')
  @Post(':id/request-changes')
  @HttpCode(204)
  async requestChanges(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: refuseSchema }) body: { note: string },
  ) {
    await this.requests.refuse(actor, id, 'changes_requested', body.note);
  }
}
