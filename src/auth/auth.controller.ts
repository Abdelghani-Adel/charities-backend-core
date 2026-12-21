import { Body, Controller, Get, HttpCode, Post, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { CookieOptions, Response } from 'express';
import { z } from 'zod';
import { AppConfig } from '../config/config.module.js';
import type { Actor } from './actor.js';
import { AuthService } from './auth.service.js';
import {
  AllowPendingPasswordChange,
  Authenticated,
  CurrentActor,
  Public,
} from './decorators.js';
import { PASSWORD_MAX_LENGTH } from './password.service.js';
import { SessionService } from './session.service.js';

const loginSchema = z.object({
  username: z.string().trim().min(1).max(100),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly config: AppConfig,
  ) {}

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.isProduction,
      path: '/',
    };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(
    @Body({ schema: loginSchema }) body: z.infer<typeof loginSchema>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { token, mustChangePassword } = await this.auth.login(
      body.username,
      body.password,
    );
    res.cookie(this.config.env.SESSION_COOKIE_NAME, token, {
      ...this.cookieOptions(),
      maxAge: this.sessions.ttlMs,
    });
    return { mustChangePassword };
  }

  @Authenticated()
  @AllowPendingPasswordChange()
  @Post('logout')
  @HttpCode(204)
  async logout(
    @CurrentActor() actor: Actor,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.auth.logout(actor);
    res.clearCookie(this.config.env.SESSION_COOKIE_NAME, this.cookieOptions());
  }

  @Authenticated()
  @AllowPendingPasswordChange()
  @Get('me')
  me(@CurrentActor() actor: Actor) {
    return this.auth.me(actor);
  }

  @Authenticated()
  @AllowPendingPasswordChange()
  @Post('change-password')
  @HttpCode(204)
  async changePassword(
    @CurrentActor() actor: Actor,
    @Body({ schema: changePasswordSchema })
    body: z.infer<typeof changePasswordSchema>,
  ) {
    await this.auth.changePassword(
      actor,
      body.currentPassword,
      body.newPassword,
    );
  }
}
