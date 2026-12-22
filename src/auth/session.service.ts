import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppConfig } from '../config/config.module.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';

const TOUCH_INTERVAL_MS = 60_000;

export const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
  ) {}

  get ttlMs() {
    return this.config.env.SESSION_TTL_HOURS * 3_600_000;
  }

  private get idleMs() {
    return this.config.env.SESSION_IDLE_TIMEOUT_MINUTES * 60_000;
  }

  /** Creates a session and returns the raw token for the cookie (never stored). */
  async create(
    userId: string,
    meta: { ip: string | null; userAgent: string | null },
    tx: Tx | PrismaService = this.prisma,
  ) {
    const token = randomBytes(32).toString('base64url');
    const session = await tx.session.create({
      data: {
        tokenHash: hashToken(token),
        userId,
        expiresAt: new Date(Date.now() + this.ttlMs),
        ip: meta.ip,
        userAgent: meta.userAgent,
      },
    });
    return { token, session };
  }

  /**
   * Finds a live session for the token with the user, their admin grants and
   * charity status. Expired or idle sessions are deleted and give null.
   * With `isActivity` false the visit does not count as the user being there.
   */
  async resolve(token: string, isActivity = true) {
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: {
        user: {
          include: { permissions: true, charity: { select: { status: true } } },
        },
      },
    });
    if (!session) return null;

    const now = Date.now();
    if (
      session.expiresAt.getTime() <= now ||
      now - session.lastSeenAt.getTime() > this.idleMs
    ) {
      await this.prisma.session.deleteMany({ where: { id: session.id } });
      return null;
    }
    const { user } = session;
    if (!user.isActive || (user.charity && user.charity.status !== 'active'))
      return null;

    if (isActivity && now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await this.prisma.session.update({
        where: { id: session.id },
        data: { lastSeenAt: new Date(now) },
      });
    }
    return session;
  }

  revoke(sessionId: string) {
    return this.prisma.session.deleteMany({ where: { id: sessionId } });
  }

  /** Ends every session of a user, optionally keeping one (the caller's own). */
  revokeAllForUser(
    userId: string,
    tx: Tx | PrismaService = this.prisma,
    exceptSessionId?: string,
  ) {
    return tx.session.deleteMany({
      where: {
        userId,
        ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
      },
    });
  }

  /** Ends every session of every user of a charity (on suspension). */
  revokeAllForCharity(charityId: string, tx: Tx | PrismaService = this.prisma) {
    return tx.session.deleteMany({ where: { user: { charityId } } });
  }
}
