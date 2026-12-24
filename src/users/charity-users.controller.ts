import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import type { Actor } from '../auth/actor.js';
import { CurrentActor, RequirePermission } from '../auth/decorators.js';
import { idParam } from '../common/fields.js';
import { type PageQuery, pageSchema } from '../common/paging.js';
import { newEmployeeSchema } from './users.schemas.js';
import { UsersService } from './users.service.js';

/** Accounts of one charity (UC-11), for its owner and for admins who manage charities. */
@RequirePermission('charity.employees.manage')
@Controller('charities/:charityId/users')
export class CharityUsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  list(
    @CurrentActor() actor: Actor,
    @Param('charityId', { schema: idParam }) charityId: string,
    @Query({ schema: pageSchema }) query: PageQuery,
  ) {
    return this.users.listForCharity(actor, charityId, query);
  }

  @Post()
  create(
    @CurrentActor() actor: Actor,
    @Param('charityId', { schema: idParam }) charityId: string,
    @Body({ schema: newEmployeeSchema })
    body: z.infer<typeof newEmployeeSchema>,
  ) {
    return this.users.createEmployee(actor, charityId, body);
  }
}
