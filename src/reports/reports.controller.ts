import { Controller, Get, Param, Query } from '@nestjs/common';
import { AbuseService } from '../abuse/abuse.service.js';
import { AidService } from '../aid/aid.service.js';
import type { Actor } from '../auth/actor.js';
import {
  Authenticated,
  CurrentActor,
  RequirePermission,
} from '../auth/decorators.js';
import { idParam } from '../common/fields.js';
import { FundraisingService } from '../fundraising/fundraising.service.js';
import { FiguresService } from './figures.service.js';
import {
  type CharitySummaryQuery,
  charitySummarySchema,
  type DuplicatesQuery,
  duplicatesSchema,
  type PeopleQuery,
  peopleSchema,
  type PlatformQuery,
  platformSchema,
  type PlatformSummaryQuery,
  platformSummarySchema,
  type RecordsQuery,
  recordsSchema,
  type ReportQuery,
  reportSchema,
} from './reports.schemas.js';
import { ReportsService } from './reports.service.js';

@Controller()
export class ReportsController {
  constructor(
    private readonly aid: AidService,
    private readonly abuse: AbuseService,
    private readonly fundraising: FundraisingService,
    private readonly figures: FiguresService,
    private readonly reports: ReportsService,
  ) {}

  /**
   * One person's history to print (FR-G1). Not paged, unlike the lists: paper
   * needs all of it, and it is one person's records.
   */
  @RequirePermission('indigents.search')
  @Get('indigents/:id/report')
  async history(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Query({ schema: reportSchema }) query: ReportQuery,
  ) {
    const [aid, reports, cases] = await Promise.all([
      this.aid.received(actor, id, query),
      this.abuse.confirmedOn(actor, id, query),
      this.fundraising.ofPerson(id, query),
    ]);
    return { aid, reports, cases };
  }

  /** reports.view_own is held by charity users only, so these are about their own charity. */
  @RequirePermission('reports.view_own')
  @Get('reports/charity')
  charity(
    @CurrentActor() actor: Actor,
    @Query({ schema: charitySummarySchema }) query: CharitySummaryQuery,
  ) {
    return this.reports.charitySummary(actor, query);
  }

  @RequirePermission('reports.view_own')
  @Get('reports/charity/people')
  charityPeople(
    @CurrentActor() actor: Actor,
    @Query({ schema: peopleSchema }) query: PeopleQuery,
  ) {
    return this.reports.charityPeople(actor, query);
  }

  @RequirePermission('reports.view_own')
  @Get('reports/charity/records')
  charityRecords(
    @CurrentActor() actor: Actor,
    @Query({ schema: recordsSchema }) query: RecordsQuery,
  ) {
    return this.reports.charityRecords(actor, query);
  }

  @RequirePermission('reports.view_all')
  @Get('reports/platform')
  platform(
    @CurrentActor() actor: Actor,
    @Query({ schema: platformSummarySchema }) query: PlatformSummaryQuery,
  ) {
    return this.reports.platformSummary(actor, query);
  }

  @RequirePermission('reports.view_all')
  @Get('reports/platform/charities')
  byCharity(
    @CurrentActor() actor: Actor,
    @Query({ schema: platformSchema }) query: PlatformQuery,
  ) {
    return this.reports.byCharity(actor, query);
  }

  @RequirePermission('reports.view_all')
  @Get('reports/platform/areas')
  byArea(
    @CurrentActor() actor: Actor,
    @Query({ schema: platformSchema }) query: PlatformQuery,
  ) {
    return this.reports.byArea(actor, query);
  }

  @RequirePermission('reports.view_all')
  @Get('reports/platform/duplicates')
  duplicates(
    @CurrentActor() actor: Actor,
    @Query({ schema: duplicatesSchema }) query: DuplicatesQuery,
  ) {
    return this.reports.duplicates(actor, query);
  }

  /** Not paged: it fills a dropdown. */
  @RequirePermission('reports.view_all')
  @Get('reports/platform/charity-names')
  charityNames() {
    return this.reports.charityNames();
  }

  /** For every charity user, whatever is switched off; the service leaves that out. */
  @Authenticated()
  @Get('dashboard/charity')
  charityDashboard(@CurrentActor() actor: Actor) {
    return this.figures.charityDashboard(actor);
  }

  /** For every admin; the service turns charity users away. */
  @RequirePermission('indigents.search')
  @Get('dashboard/platform')
  platformDashboard(@CurrentActor() actor: Actor) {
    return this.figures.platformDashboard(actor);
  }
}
