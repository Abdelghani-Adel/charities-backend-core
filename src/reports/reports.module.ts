import { Module } from '@nestjs/common';
import { AbuseModule } from '../abuse/abuse.module.js';
import { AidModule } from '../aid/aid.module.js';
import { FundraisingModule } from '../fundraising/fundraising.module.js';
import { IndigentsModule } from '../indigents/indigents.module.js';
import { FiguresService } from './figures.service.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

@Module({
  imports: [AbuseModule, AidModule, FundraisingModule, IndigentsModule],
  controllers: [ReportsController],
  providers: [FiguresService, ReportsService],
})
export class ReportsModule {}
