import { Module } from '@nestjs/common';
import { AidModule } from '../aid/aid.module.js';
import { ListsModule } from '../lists/lists.module.js';
import { ImportController } from './import/import.controller.js';
import { ImportService } from './import/import.service.js';
import { IndigentsController } from './indigents.controller.js';
import { IndigentsService } from './indigents.service.js';
import { RequestsController } from './requests.controller.js';
import { RequestsService } from './requests.service.js';

@Module({
  imports: [AidModule, ListsModule],
  controllers: [ImportController, IndigentsController, RequestsController],
  providers: [IndigentsService, RequestsService, ImportService],
  exports: [RequestsService],
})
export class IndigentsModule {}
