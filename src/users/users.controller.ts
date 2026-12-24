import {
  Body,
  Controller,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import type { Actor } from '../auth/actor.js';
import {
  Authenticated,
  CurrentActor,
  RequirePermission,
} from '../auth/decorators.js';
import { PASSWORD_MAX_LENGTH } from '../auth/password.service.js';
import { EMPLOYEE_GRANTABLE } from '../auth/permissions.js';
import { idParam, phone, requiredText } from '../common/fields.js';
import { UsersService } from './users.service.js';

const resetPasswordSchema = z.object({
  newPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

const updateUserSchema = z
  .object({ fullName: requiredText(200), phone })
  .partial();

const employeePermissionsSchema = z.object({
  permissions: z
    .array(z.enum(EMPLOYEE_GRANTABLE))
    .transform((list) => [...new Set(list)]),
});

/** Actions on someone else's account. Who may act on whom: auth/policies.ts. */
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  // The permission depends on the target, so the service decides.
  @Authenticated()
  @Patch(':id')
  @HttpCode(204)
  async update(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: updateUserSchema }) body: z.infer<typeof updateUserSchema>,
  ) {
    await this.users.update(actor, id, body);
  }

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

  @RequirePermission('charity.employees.grant')
  @Put(':id/permissions')
  @HttpCode(204)
  async setPermissions(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: employeePermissionsSchema })
    body: z.infer<typeof employeePermissionsSchema>,
  ) {
    await this.users.setEmployeePermissions(actor, id, body.permissions);
  }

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
