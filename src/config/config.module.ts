import { Global, Module } from '@nestjs/common';
import { ConfigModule as NestConfigModule } from '@nestjs/config';
import { validateEnv, type Env } from './env.js';

/** Typed access to the validated environment: inject AppConfig, read config.env.X */
export class AppConfig {
  constructor(readonly env: Env) {}
  get isProduction() {
    return this.env.NODE_ENV === 'production';
  }
}

@Global()
@Module({
  // forRoot loads .env into process.env (real environment variables win) and fails fast if invalid.
  imports: [
    NestConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
  ],
  providers: [
    {
      provide: AppConfig,
      useFactory: () => new AppConfig(validateEnv(process.env)),
    },
  ],
  exports: [AppConfig],
})
export class ConfigModule {}
