import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { AppConfig } from '../config/config.module.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { createAdapter } from './adapter.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: AppConfig) {
    super({
      adapter: createAdapter(config.env.DATABASE_URL),
    });
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}

/** A transaction client, for services that must write inside the caller's transaction. */
export type Tx = Parameters<Parameters<PrismaService['$transaction']>[0]>[0];
