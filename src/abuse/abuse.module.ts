import { Module } from '@nestjs/common';
import { AbuseController, FlagsController } from './abuse.controller.js';
import { AbuseService } from './abuse.service.js';

@Module({
  controllers: [AbuseController, FlagsController],
  providers: [AbuseService],
  exports: [AbuseService],
})
export class AbuseModule {}
