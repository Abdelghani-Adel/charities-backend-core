import { Module } from '@nestjs/common';
import { AdminsController } from './admins.controller.js';
import { AdminsService } from './admins.service.js';
import { CharityUsersController } from './charity-users.controller.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  controllers: [UsersController, CharityUsersController, AdminsController],
  providers: [UsersService, AdminsService],
  exports: [UsersService],
})
export class UsersModule {}
