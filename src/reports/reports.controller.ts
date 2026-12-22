import { Controller, Get, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { AbuseService } from '../abuse/abuse.service.js';
import { AidService } from '../aid/aid.service.js';
import type { Actor } from '../auth/actor.js';
import { CurrentActor, RequirePermission } from '../auth/decorators.js';
import { idParam } from '../common/fields.js';
import { periodFields } from '../common/period.js';

const historySchema = z.object({
  ...periodFields,
  categoryId: z.uuid().optional(),
});

@Controller()
export class ReportsController {
  constructor(
    private readonly aid: AidService,
    private readonly abuse: AbuseService,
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
    @Query({ schema: historySchema }) query: z.infer<typeof historySchema>,
  ) {
    const [aid, reports] = await Promise.all([
      this.aid.received(actor, id, query),
      this.abuse.confirmedOn(actor, id, query),
    ]);
    return { aid, reports };
  }
}
