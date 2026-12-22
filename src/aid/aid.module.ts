import { Module } from '@nestjs/common';
import { AidController } from './aid.controller.js';
import { AidService } from './aid.service.js';

@Module({
  controllers: [AidController],
  providers: [AidService],
  exports: [AidService],
})
export class AidModule {}
