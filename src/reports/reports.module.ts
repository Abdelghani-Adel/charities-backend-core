import { Module } from '@nestjs/common';
import { AbuseModule } from '../abuse/abuse.module.js';
import { AidModule } from '../aid/aid.module.js';
import { ReportsController } from './reports.controller.js';

@Module({
  imports: [AbuseModule, AidModule],
  controllers: [ReportsController],
})
export class ReportsModule {}
