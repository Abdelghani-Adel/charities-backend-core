import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Stable error codes the web app translates. Add new codes here; never change
 * an existing one, since the web app keys its messages on them.
 */
export const ErrorCode = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  CHARITY_SUSPENDED: 'CHARITY_SUSPENDED',
  PASSWORD_CHANGE_REQUIRED: 'PASSWORD_CHANGE_REQUIRED',
  WEAK_PASSWORD: 'WEAK_PASSWORD',
  FORBIDDEN: 'FORBIDDEN',
  BAD_ORIGIN: 'BAD_ORIGIN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  /** Similar recent aid; send again with a reason per person (FR-D5) */
  DUPLICATE_AID: 'DUPLICATE_AID',
  BAD_FILE: 'BAD_FILE',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  TOO_MANY_REQUESTS: 'TOO_MANY_REQUESTS',
  INTERNAL: 'INTERNAL',
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export class AppError extends HttpException {
  constructor(
    readonly code: ErrorCode,
    status: HttpStatus,
    message: string = code,
    readonly details?: unknown,
  ) {
    super({ code, message, details }, status);
  }

  static notFound(what = 'Resource') {
    return new AppError(
      ErrorCode.NOT_FOUND,
      HttpStatus.NOT_FOUND,
      `${what} not found`,
    );
  }
  static forbidden(message = 'Not allowed') {
    return new AppError(ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN, message);
  }
  static conflict(message: string, details?: unknown) {
    return new AppError(
      ErrorCode.CONFLICT,
      HttpStatus.CONFLICT,
      message,
      details,
    );
  }
}
