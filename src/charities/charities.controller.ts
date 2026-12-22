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
import {
  type CharityList,
  charityListSchema,
  type CreateCharity,
  createCharitySchema,
  type UpdateCharity,
  updateCharitySchema,
} from './charities.schemas.js';
import { CharitiesService } from './charities.service.js';

/** Platform side of charities (UC-01). An owner's view of their own charity is separate. */
@RequirePermission('charities.manage')
@Controller('charities')
export class CharitiesController {
  constructor(private readonly charities: CharitiesService) {}

  @Get()
  list(@Query({ schema: charityListSchema }) query: CharityList) {
    return this.charities.list(query);
  }

  /** Every charity by name, for choosing one in a form. */
  @Get('options')
  options() {
    return this.charities.options();
  }

  @Get(':id')
  get(@Param('id', { schema: idParam }) id: string) {
    return this.charities.get(id);
  }

  @Post()
  create(
    @CurrentActor() actor: Actor,
    @Body({ schema: createCharitySchema }) body: CreateCharity,
  ) {
    return this.charities.create(actor, body);
  }

  @Patch(':id')
  @HttpCode(204)
  async update(
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: updateCharitySchema }) body: UpdateCharity,
  ) {
    await this.charities.update(id, body);
  }

  @Post(':id/suspend')
  @HttpCode(204)
  async suspend(@Param('id', { schema: idParam }) id: string) {
    await this.charities.setStatus(id, 'suspended');
  }

  @Post(':id/activate')
  @HttpCode(204)
  async activate(@Param('id', { schema: idParam }) id: string) {
    await this.charities.setStatus(id, 'active');
  }
}
