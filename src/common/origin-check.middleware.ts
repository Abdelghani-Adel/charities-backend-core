import { HttpStatus } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { AppError, ErrorCode } from './errors/app-error.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence on top of SameSite=Lax: a state-changing request that carries an
 * Origin header must come from the web app. Browsers always send Origin on
 * cross-site POSTs; non-browser clients (scripts, tests) send none and pass.
 */
export function originCheck(allowedOrigin: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const origin = req.header('origin');
    if (SAFE_METHODS.has(req.method) || !origin || origin === allowedOrigin)
      return next();
    throw new AppError(
      ErrorCode.BAD_ORIGIN,
      HttpStatus.FORBIDDEN,
      'Request origin not allowed',
    );
  };
}
