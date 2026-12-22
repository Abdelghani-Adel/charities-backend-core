import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import {
  Authenticated,
  CurrentActor,
  RequirePermission,
} from '../auth/decorators.js';
import { idParam } from '../common/fields.js';
import {
  type AidCategoryInput,
  aidCategorySchema,
  type ListItemInput,
  listItemSchema,
} from './lists.schemas.js';
import { ListsService } from './lists.service.js';

/** Everyone's forms read the lists; only who manages them may change them. Nothing is deleted. */
@Controller('lists')
export class ListsController {
  constructor(private readonly lists: ListsService) {}

  @Authenticated()
  @Get()
  all(@CurrentActor() actor: Actor) {
    return this.lists.all(actor);
  }

  @RequirePermission('lists.manage')
  @Post('districts')
  addDistrict(@Body({ schema: listItemSchema }) body: ListItemInput) {
    return this.lists.create('district', body);
  }

  @RequirePermission('lists.manage')
  @Put('districts/:id')
  @HttpCode(204)
  async updateDistrict(
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: listItemSchema }) body: ListItemInput,
  ) {
    await this.lists.update('district', id, body);
  }

  @RequirePermission('lists.manage')
  @Post('indigent-types')
  addIndigentType(@Body({ schema: listItemSchema }) body: ListItemInput) {
    return this.lists.create('indigentType', body);
  }

  @RequirePermission('lists.manage')
  @Put('indigent-types/:id')
  @HttpCode(204)
  async updateIndigentType(
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: listItemSchema }) body: ListItemInput,
  ) {
    await this.lists.update('indigentType', id, body);
  }

  @RequirePermission('lists.manage')
  @Post('aid-categories')
  addAidCategory(@Body({ schema: aidCategorySchema }) body: AidCategoryInput) {
    return this.lists.create('aidCategory', body);
  }

  @RequirePermission('lists.manage')
  @Put('aid-categories/:id')
  @HttpCode(204)
  async updateAidCategory(
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: aidCategorySchema }) body: AidCategoryInput,
  ) {
    await this.lists.update('aidCategory', id, body);
  }
}
