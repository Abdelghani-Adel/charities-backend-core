import { Module } from '@nestjs/common';
import { AbuseController } from './abuse.controller.js';
import { AbuseService } from './abuse.service.js';

@Module({
  controllers: [AbuseController],
  providers: [AbuseService],
})
export class AbuseModule {}
