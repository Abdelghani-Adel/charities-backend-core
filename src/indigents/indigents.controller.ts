import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { CurrentActor, RequirePermission } from '../auth/decorators.js';
import { idParam } from '../common/fields.js';
import { SearchText } from '../common/search-text.js';
import {
  changesSchema,
  type IndigentChanges,
  type IndigentInput,
  type IndigentList,
  indigentSchema,
  lookupSchema,
  listSchema,
} from './indigents.schemas.js';
import { IndigentsService } from './indigents.service.js';

/**
 * The shared registry. National IDs, names and phones stay out of URLs,
 * which end up in logs: a lookup is a POST, and the list takes them in a header.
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
  @Get()
  list(
    @CurrentActor() actor: Actor,
    @Query({ schema: listSchema }) query: IndigentList,
    @SearchText() q: string,
  ) {
    return this.indigents.list(actor, { ...query, q });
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
