import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor, RequirePermission } from '../auth/decorators.js';
import { idParam } from '../common/fields.js';
import {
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
  get(@Param('id', { schema: idParam }) id: string) {
    return this.indigents.get(id);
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
