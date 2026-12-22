import { Module } from '@nestjs/common';
import { AbuseModule } from '../abuse/abuse.module.js';
import { AidModule } from '../aid/aid.module.js';
import { IndigentsModule } from '../indigents/indigents.module.js';
import { FiguresService } from './figures.service.js';
import { ReportsController } from './reports.controller.js';

@Module({
  imports: [AbuseModule, AidModule, IndigentsModule],
  controllers: [ReportsController],
  providers: [FiguresService],
})
export class ReportsModule {}
