import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';

/** Shared by main.ts and the e2e tests, so tests run the real HTTP setup. */
export function configureApp(app: INestApplication) {
  const express = app as NestExpressApplication;
  express.set('trust proxy', 1);
  express.setGlobalPrefix('api');
  express.use(helmet());
  express.use(cookieParser());
  express.enableShutdownHooks();
  return express;
}
