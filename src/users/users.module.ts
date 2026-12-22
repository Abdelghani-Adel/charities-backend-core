import { Module } from '@nestjs/common';
import { CharityUsersController } from './charity-users.controller.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  controllers: [UsersController, CharityUsersController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
