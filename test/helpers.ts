import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import argon2 from 'argon2';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import type {
  AdminPermissionKey,
  Role,
} from '../src/generated/prisma/enums.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

export const PASSWORD = 'test-password-123';
let passwordHash: Promise<string> | undefined;

export async function createTestApp(extra: { controllers?: any[] } = {}) {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers: extra.controllers ?? [],
  }).compile();
  const app = configureApp(
    moduleRef.createNestApplication<NestExpressApplication>({ logger: false }),
  );
  await app.init();
  const prisma = app.get(PrismaService);
  const http = () => request(app.getHttpServer() as App);
  return { app, prisma, http };
}

export type TestApp = Awaited<ReturnType<typeof createTestApp>>;

export async function createCharity(
  prisma: PrismaService,
  status: 'active' | 'suspended' = 'active',
) {
  return prisma.charity.create({
    data: {
      nameAr: 'جمعية اختبار',
      licenseNumber: `LIC-${randomUUID()}`,
      status,
    },
  });
}

export async function createUser(
  prisma: PrismaService,
  opts: {
    role: Role;
    charityId?: string | null;
    mustChangePassword?: boolean;
    isActive?: boolean;
    grants?: AdminPermissionKey[];
  },
) {
  passwordHash ??= argon2.hash(PASSWORD, { type: argon2.argon2id });
  const user = await prisma.user.create({
    data: {
      username: `u-${randomUUID().slice(0, 12)}`,
      fullName: 'Test user',
      passwordHash: await passwordHash,
      role: opts.role,
      charityId: opts.charityId ?? null,
      mustChangePassword: opts.mustChangePassword ?? false,
      isActive: opts.isActive ?? true,
    },
  });
  if (opts.grants?.length) {
    const superAdmin = await prisma.user
      .findFirstOrThrow({ where: { role: 'super_admin' } })
      .catch(() => user);
    await prisma.adminPermission.createMany({
      data: opts.grants.map((permission) => ({
        userId: user.id,
        permission,
        grantedById: superAdmin.id,
      })),
    });
  }
  return user;
}

/** Signs in and returns the session cookie header to send back. */
export async function login(t: TestApp, username: string, password = PASSWORD) {
  const res = await t
    .http()
    .post('/api/auth/login')
    .send({ username, password })
    .expect(200);
  const cookie = res.headers['set-cookie'] as unknown as string[];
  return cookie[0].split(';')[0];
}
