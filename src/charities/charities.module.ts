import { Module } from '@nestjs/common';
import { ListsModule } from '../lists/lists.module.js';
import { UsersModule } from '../users/users.module.js';
import { CharitiesController } from './charities.controller.js';
import { CharitiesService } from './charities.service.js';

@Module({
  imports: [UsersModule, ListsModule],
  controllers: [CharitiesController],
  providers: [CharitiesService],
})
export class CharitiesModule {}
