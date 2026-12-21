/**
 * Creates the single super admin (Sprint 0) if there is none yet.
 * Reads SEED_SUPER_ADMIN_USERNAME / SEED_SUPER_ADMIN_PASSWORD; the account must
 * change its password at first login. Safe to run more than once.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import argon2 from 'argon2';
import { PrismaClient } from '../src/generated/prisma/client.js';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

async function main() {
  const existing = await prisma.user.findFirst({
    where: { role: 'super_admin' },
  });
  if (existing) {
    console.log(
      `Super admin already exists (${existing.username}); nothing to do.`,
    );
    return;
  }
  const username = (process.env.SEED_SUPER_ADMIN_USERNAME ?? '')
    .trim()
    .toLowerCase();
  const password = process.env.SEED_SUPER_ADMIN_PASSWORD ?? '';
  if (!username || password.length < 10) {
    throw new Error(
      'Set SEED_SUPER_ADMIN_USERNAME and SEED_SUPER_ADMIN_PASSWORD (10+ characters) in .env',
    );
  }
  await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        username,
        fullName: 'Super admin',
        passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
        role: 'super_admin',
        mustChangePassword: true,
      },
    });
    await tx.auditLog.create({
      data: {
        action: 'user.created',
        entityType: 'user',
        entityId: user.id,
        after: { username, role: 'super_admin', source: 'seed' },
      },
    });
    console.log(
      `Created super admin "${username}". Change the password at first login.`,
    );
  });
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
