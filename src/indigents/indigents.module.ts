import { Module } from '@nestjs/common';
import { ImportController } from './import/import.controller.js';
import { ImportService } from './import/import.service.js';
import { IndigentsController } from './indigents.controller.js';
import { IndigentsService } from './indigents.service.js';
import { RequestsController } from './requests.controller.js';
import { RequestsService } from './requests.service.js';

@Module({
  controllers: [ImportController, IndigentsController, RequestsController],
  providers: [IndigentsService, RequestsService, ImportService],
})
export class IndigentsModule {}
