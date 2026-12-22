import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { CharitiesController } from './charities.controller.js';
import { CharitiesService } from './charities.service.js';

@Module({
  imports: [UsersModule],
  controllers: [CharitiesController],
  providers: [CharitiesService],
})
export class CharitiesModule {}
