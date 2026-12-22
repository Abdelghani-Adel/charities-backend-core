import { Controller, Get, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { AbuseService } from '../abuse/abuse.service.js';
import { AidService } from '../aid/aid.service.js';
import type { Actor } from '../auth/actor.js';
import { CurrentActor, RequirePermission } from '../auth/decorators.js';
import { idParam } from '../common/fields.js';
import { periodFields } from '../common/period.js';
import { FundraisingService } from '../fundraising/fundraising.service.js';
import { FiguresService } from './figures.service.js';

const reportSchema = z.object({
  ...periodFields,
  categoryId: z.uuid().optional(),
});

const platformReportSchema = reportSchema.extend({
  charityId: z.uuid().optional(),
  districtId: z.uuid().optional(),
});

@Controller()
export class ReportsController {
  constructor(
    private readonly aid: AidService,
    private readonly abuse: AbuseService,
    private readonly fundraising: FundraisingService,
    private readonly figures: FiguresService,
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
    @Query({ schema: reportSchema }) query: z.infer<typeof reportSchema>,
  ) {
    const [aid, reports, cases] = await Promise.all([
      this.aid.received(actor, id, query),
      this.abuse.confirmedOn(actor, id, query),
      this.fundraising.ofPerson(id, query),
    ]);
    return { aid, reports, cases };
  }

  /** aid.record is held by charity users only, so these two are about their own charity. */
  @RequirePermission('aid.record')
  @Get('reports/charity')
  charity(
    @CurrentActor() actor: Actor,
    @Query({ schema: reportSchema }) query: z.infer<typeof reportSchema>,
  ) {
    return this.figures.charityReport(actor, query);
  }

  @RequirePermission('reports.view_all')
  @Get('reports/platform')
  platform(
    @CurrentActor() actor: Actor,
    @Query({ schema: platformReportSchema })
    query: z.infer<typeof platformReportSchema>,
  ) {
    return this.figures.platformReport(actor, query);
  }

  /** Not paged: it fills a dropdown. */
  @RequirePermission('reports.view_all')
  @Get('reports/platform/charities')
  charityNames() {
    return this.figures.charityNames();
  }

  @RequirePermission('aid.record')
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
