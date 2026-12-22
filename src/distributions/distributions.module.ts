import { Module } from '@nestjs/common';
import { AidModule } from '../aid/aid.module.js';
import { DistributionsController } from './distributions.controller.js';
import { DistributionsService } from './distributions.service.js';

@Module({
  imports: [AidModule],
  controllers: [DistributionsController],
  providers: [DistributionsService],
})
export class DistributionsModule {}
