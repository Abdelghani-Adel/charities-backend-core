import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import type { Actor } from '../auth/actor.js';
import { CurrentActor, RequirePermission } from '../auth/decorators.js';
import { GRANTABLE_PERMISSIONS } from '../auth/permissions.js';
import { idParam } from '../common/fields.js';
import { type PageQuery, pageSchema } from '../common/paging.js';
import { AdminsService } from './admins.service.js';
import { newUserSchema } from './users.schemas.js';

const permissionsSchema = z.object({
  permissions: z
    .array(z.enum(GRANTABLE_PERMISSIONS))
    .transform((list) => [...new Set(list)]),
});
const newAdminSchema = newUserSchema.extend(permissionsSchema.shape);

/** Admins and what each may do: the super admin only (FR-A2). Their accounts are otherwise handled by /users. */
@RequirePermission('admins.manage')
@Controller('admins')
export class AdminsController {
  constructor(private readonly admins: AdminsService) {}

  @Get()
  list(@Query({ schema: pageSchema }) { page }: PageQuery) {
    return this.admins.list(page);
  }

  @Post()
  create(
    @CurrentActor() actor: Actor,
    @Body({ schema: newAdminSchema }) body: z.infer<typeof newAdminSchema>,
  ) {
    return this.admins.create(actor, body);
  }

  @Put(':id/permissions')
  @HttpCode(204)
  async setPermissions(
    @CurrentActor() actor: Actor,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: permissionsSchema })
    body: z.infer<typeof permissionsSchema>,
  ) {
    await this.admins.setPermissions(actor, id, body.permissions);
  }
}
