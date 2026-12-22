import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { AbuseModule } from './abuse/abuse.module.js';
import { AidModule } from './aid/aid.module.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CharitiesModule } from './charities/charities.module.js';
import { AllExceptionsFilter } from './common/errors/all-exceptions.filter.js';
import { originCheck } from './common/origin-check.middleware.js';
import { requestContextMiddleware } from './common/request-context.js';
import { validationPipe } from './common/validation.js';
import { AppConfig, ConfigModule } from './config/config.module.js';
import { DistributionsModule } from './distributions/distributions.module.js';
import { FundraisingModule } from './fundraising/fundraising.module.js';
import { HealthController } from './health/health.controller.js';
import { IndigentsModule } from './indigents/indigents.module.js';
import { ListsModule } from './lists/lists.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        pinoHttp: {
          level: config.env.NODE_ENV === 'test' ? 'silent' : 'info',
          transport: config.isProduction
            ? undefined
            : { target: 'pino-pretty', options: { singleLine: true } },
          // Keep request logs short and free of cookies and other headers.
          serializers: {
            req: (req: { id: unknown; method: string; url: string }) => ({
              id: req.id,
              method: req.method,
              url: req.url,
            }),
            res: (res: { statusCode: number }) => ({
              statusCode: res.statusCode,
            }),
          },
        },
      }),
    }),
    // Generous default; login has its own tighter limit.
    ThrottlerModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: 300 }],
        // e2e tests sign in many times from one address; lockout is tested instead
        skipIf: () => config.env.NODE_ENV === 'test',
      }),
    }),
    PrismaModule,
    AuditModule,
    NotificationsModule,
    AuthModule,
    UsersModule,
    ListsModule,
    CharitiesModule,
    IndigentsModule,
    AidModule,
    DistributionsModule,
    AbuseModule,
    FundraisingModule,
    ReportsModule,
  ],
  controllers: [HealthController],
  providers: [
    // Throttler runs before the access guard (registration order).
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_PIPE, useValue: validationPipe },
  ],
})
export class AppModule implements NestModule {
  constructor(private readonly config: AppConfig) {}

  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(
        requestContextMiddleware,
        originCheck(this.config.env.WEB_APP_ORIGIN),
      )
      .forRoutes('*path');
  }
}
