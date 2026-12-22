import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import type { Actor } from '../auth/actor.js';
import {
  Authenticated,
  CurrentActor,
  RequirePermission,
} from '../auth/decorators.js';
import { PASSWORD_MAX_LENGTH } from '../auth/password.service.js';
import { idParam } from '../common/fields.js';
import { UsersService } from './users.service.js';

const resetPasswordSchema = z.object({
  newPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

/** Actions on someone else's account. Who may act on whom: auth/policies.ts. */
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @RequirePermission('users.reset_password')
  @Post(':id/reset-password')
  @HttpCode(204)
  async resetPassword(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: resetPasswordSchema })
    body: z.infer<typeof resetPasswordSchema>,
  ) {
    await this.users.resetPassword(actor, id, body.newPassword);
  }

  // The permission depends on the target, so the service decides.
  @Authenticated()
  @Post(':id/deactivate')
  @HttpCode(204)
  async deactivate(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
  ) {
    await this.users.setActive(actor, id, false);
  }

  @Authenticated()
  @Post(':id/activate')
  @HttpCode(204)
  async activate(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
  ) {
    await this.users.setActive(actor, id, true);
  }
}
