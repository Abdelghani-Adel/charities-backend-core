import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Actor } from '../auth/actor.js';

export interface RequestContextData {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
  /** Set by the access guard once the session is resolved */
  actor?: Actor;
}

const storage = new AsyncLocalStorage<RequestContextData>();

/** Per-request data (actor, IP, request id) readable anywhere without passing it down. */
export const RequestContext = {
  get(): RequestContextData | undefined {
    return storage.getStore();
  },
  actor(): Actor | undefined {
    return storage.getStore()?.actor;
  },
  setActor(actor: Actor) {
    const store = storage.getStore();
    if (store) store.actor = actor;
  },
  run<T>(data: RequestContextData, fn: () => T): T {
    return storage.run(data, fn);
  },
};

/** Express middleware: opens the context for each request. */
export function requestContextMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const incoming = req.header('x-request-id');
  const requestId =
    incoming && /^[\w-]{1,64}$/.test(incoming) ? incoming : randomUUID();
  res.setHeader('x-request-id', requestId);
  storage.run(
    {
      requestId,
      ip: req.ip ?? null,
      userAgent: req.header('user-agent')?.slice(0, 512) ?? null,
    },
    next,
  );
}
