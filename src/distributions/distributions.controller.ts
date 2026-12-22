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
import type { DistributionStatus } from '../generated/prisma/enums.js';
import {
  chosenSchema,
  type DistributionInput,
  type DistributionList,
  distributionListSchema,
  distributionSchema,
  type Matching,
  matchingSchema,
  type PeopleSearch,
  peopleSchema,
  reasonSchema,
  receiveSchema,
  type Sheet,
  sheetSchema,
  statusSchema,
} from './distributions.schemas.js';
import { DistributionsService } from './distributions.service.js';

/** Distribution days of the user's own charity; the service scopes them. */
@Controller('distributions')
export class DistributionsController {
  constructor(private readonly distributions: DistributionsService) {}

  @RequirePermission('aid.record')
  @Get()
  list(
    @CurrentActor() actor: Actor,
    @Query({ schema: distributionListSchema }) query: DistributionList,
  ) {
    return this.distributions.list(actor, query);
  }

  @RequirePermission('distributions.manage')
  @Post()
  create(
    @CurrentActor() actor: Actor,
    @Body({ schema: distributionSchema }) body: DistributionInput,
  ) {
    return this.distributions.create(actor, body);
  }

  @RequirePermission('aid.record')
  @Get(':id')
  get(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
  ) {
    return this.distributions.get(actor, id);
  }

  @RequirePermission('distributions.manage')
  @Put(':id')
  @HttpCode(204)
  async update(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: distributionSchema }) body: DistributionInput,
  ) {
    await this.distributions.update(actor, id, body);
  }

  @RequirePermission('distributions.manage')
  @Put(':id/status')
  @HttpCode(204)
  async setStatus(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: statusSchema }) body: { status: DistributionStatus },
  ) {
    await this.distributions.setStatus(actor, id, body.status);
  }

  /** Everyone at once, for the printed list */
  @RequirePermission('aid.record')
  @Get(':id/sheet')
  sheet(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Query({ schema: sheetSchema }) query: Sheet,
  ) {
    return this.distributions.sheet(actor, id, query);
  }

  /** In a POST body, since names and National IDs stay out of URLs */
  @RequirePermission('aid.record')
  @Post(':id/people/search')
  @HttpCode(200)
  people(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: peopleSchema }) body: PeopleSearch,
  ) {
    return this.distributions.people(actor, id, body);
  }

  @RequirePermission('distributions.manage')
  @Post(':id/people')
  @HttpCode(200)
  add(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: chosenSchema }) body: { indigentIds: string[] },
  ) {
    return this.distributions.add(actor, id, body.indigentIds);
  }

  /** Everyone the filters of the registry list match */
  @RequirePermission('distributions.manage')
  @Post(':id/people/matching')
  @HttpCode(200)
  addMatching(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: matchingSchema }) body: Matching,
  ) {
    return this.distributions.addMatching(actor, id, body);
  }

  @RequirePermission('distributions.manage')
  @Post(':id/people/remove')
  @HttpCode(204)
  async remove(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: chosenSchema }) body: { indigentIds: string[] },
  ) {
    await this.distributions.remove(actor, id, body.indigentIds);
  }

  @RequirePermission('distributions.manage')
  @Post(':id/people/reason')
  @HttpCode(204)
  async giveReason(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: reasonSchema })
    body: { indigentIds: string[]; reason: string },
  ) {
    await this.distributions.giveReason(
      actor,
      id,
      body.indigentIds,
      body.reason,
    );
  }

  @RequirePermission('aid.record')
  @Post(':id/people/:indigentId/receive')
  receive(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Param('indigentId', { schema: idParam }) indigentId: string,
    @Body({ schema: receiveSchema }) body: { reason?: string | null },
  ) {
    return this.distributions.receive(actor, id, indigentId, body.reason);
  }
}
