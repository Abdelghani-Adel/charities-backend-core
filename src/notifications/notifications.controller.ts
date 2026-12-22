import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import {
  Authenticated,
  CurrentActor,
  NotActivity,
} from '../auth/decorators.js';
import { idParam } from '../common/fields.js';
import {
  type NotificationList,
  notificationListSchema,
} from './notifications.schemas.js';
import { NotificationsService } from './notifications.service.js';

/** Everyone reads their own only. */
@Authenticated()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(
    @CurrentActor() actor: Actor,
    @Query({ schema: notificationListSchema }) query: NotificationList,
  ) {
    return this.notifications.list(actor, query);
  }

  /** The web app asks this every minute by itself. */
  @NotActivity()
  @Get('unread-count')
  async count(@CurrentActor() actor: Actor) {
    return { count: await this.notifications.count(actor) };
  }

  @Post('read-all')
  @HttpCode(204)
  async markAllRead(@CurrentActor() actor: Actor) {
    await this.notifications.markAllRead(actor);
  }

  @Post(':id/read')
  @HttpCode(204)
  async markRead(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
  ) {
    await this.notifications.markRead(actor, id);
  }
}
