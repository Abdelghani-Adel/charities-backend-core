import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import type { RequestListener } from 'node:http';
import { AppModule } from './app.module.js';
import { configureApp } from './configure-app.js';

/** The API without a port of its own, for hosts that call it per request (Vercel). */
export async function createHandler(): Promise<RequestListener> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  configureApp(app);
  await app.init();
  return app.getHttpAdapter().getInstance() as RequestListener;
}
