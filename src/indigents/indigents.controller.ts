import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor, RequirePermission } from '../auth/decorators.js';
import { idParam } from '../common/fields.js';
import {
  changesSchema,
  type IndigentChanges,
  type IndigentInput,
  type IndigentSearch,
  indigentSchema,
  lookupSchema,
  searchSchema,
} from './indigents.schemas.js';
import { IndigentsService } from './indigents.service.js';

/**
 * The shared registry. Lookups are POSTs so that National IDs, names and phones
 * stay out of URLs, which end up in logs and browser history.
 */
@Controller('indigents')
export class IndigentsController {
  constructor(private readonly indigents: IndigentsService) {}

  @RequirePermission('indigents.search')
  @Post('lookup')
  @HttpCode(200)
  lookup(
    @CurrentActor() actor: Actor,
    @Body({ schema: lookupSchema }) body: { nationalId: string },
  ) {
    return this.indigents.lookup(actor, body.nationalId);
  }

  @RequirePermission('indigents.search')
  @Post('search')
  @HttpCode(200)
  search(
    @CurrentActor() actor: Actor,
    @Body({ schema: searchSchema }) body: IndigentSearch,
  ) {
    return this.indigents.search(actor, body);
  }

  @RequirePermission('indigents.search')
  @Get(':id')
  get(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
  ) {
    return this.indigents.get(actor, id);
  }

  @RequirePermission('indigents.review')
  @Patch(':id')
  @HttpCode(204)
  async edit(
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: changesSchema }) body: IndigentChanges,
  ) {
    await this.indigents.edit(id, body);
  }

  @RequirePermission('indigents.review')
  @Post()
  add(
    @CurrentActor() actor: Actor,
    @Body({ schema: indigentSchema }) body: IndigentInput,
  ) {
    return this.indigents.addDirectly(actor, body);
  }
}
