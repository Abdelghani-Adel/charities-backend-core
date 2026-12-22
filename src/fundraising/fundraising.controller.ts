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
import { type PageQuery, pageSchema } from '../common/paging.js';
import {
  cancelContributionSchema,
  type CaseInput,
  type CaseList,
  caseListSchema,
  caseSchema,
  closeSchema,
  type Closing,
  contributionSchema,
  type NewCase,
  newCaseSchema,
  type NewContribution,
} from './fundraising.schemas.js';
import { FundraisingService } from './fundraising.service.js';

/** Every signed-in user sees every case (FR-F2). */
@Controller('fundraising')
export class FundraisingController {
  constructor(private readonly fundraising: FundraisingService) {}

  @RequirePermission('indigents.search')
  @Get()
  list(
    @CurrentActor() actor: Actor,
    @Query({ schema: caseListSchema }) query: CaseList,
  ) {
    return this.fundraising.list(actor, query);
  }

  @RequirePermission('fundraising.manage')
  @Post()
  create(
    @CurrentActor() actor: Actor,
    @Body({ schema: newCaseSchema }) body: NewCase,
  ) {
    return this.fundraising.create(actor, body);
  }

  @RequirePermission('indigents.search')
  @Get(':id')
  get(@Param('id', { schema: idParam }) id: string) {
    return this.fundraising.get(id);
  }

  @RequirePermission('fundraising.manage')
  @Put(':id')
  @HttpCode(204)
  async update(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: caseSchema }) body: CaseInput,
  ) {
    await this.fundraising.update(actor, id, body);
  }

  @RequirePermission('fundraising.manage')
  @Post(':id/close')
  @HttpCode(204)
  async close(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: closeSchema }) body: Closing,
  ) {
    await this.fundraising.close(actor, id, body);
  }

  @RequirePermission('indigents.search')
  @Get(':id/contributions')
  contributions(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Query({ schema: pageSchema }) { page }: PageQuery,
  ) {
    return this.fundraising.contributions(actor, id, page);
  }

  @RequirePermission('fundraising.contribute')
  @Post(':id/contributions')
  contribute(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: contributionSchema }) body: NewContribution,
  ) {
    return this.fundraising.contribute(actor, id, body);
  }

  @RequirePermission('fundraising.contribute')
  @Post(':id/contributions/:contributionId/cancel')
  @HttpCode(204)
  async cancelContribution(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Param('contributionId', { schema: idParam }) contributionId: string,
    @Body({ schema: cancelContributionSchema }) body: { reason: string },
  ) {
    await this.fundraising.cancelContribution(
      actor,
      id,
      contributionId,
      body.reason,
    );
  }
}
