import { Module } from '@nestjs/common';
import { FundraisingController } from './fundraising.controller.js';
import { FundraisingService } from './fundraising.service.js';

@Module({
  controllers: [FundraisingController],
  providers: [FundraisingService],
  exports: [FundraisingService],
})
export class FundraisingModule {}
