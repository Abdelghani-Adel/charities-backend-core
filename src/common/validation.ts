import { HttpStatus, StandardSchemaValidationPipe } from '@nestjs/common';
import { AppError, ErrorCode } from './errors/app-error.js';

/**
 * Global pipe: validates any @Body({ schema }) / @Param(name, { schema }) / @Query({ schema })
 * with zod (Standard Schema) and answers VALIDATION_FAILED with field paths.
 */
export const validationPipe = new StandardSchemaValidationPipe({
  exceptionFactory: (issues) =>
    new AppError(
      ErrorCode.VALIDATION_FAILED,
      HttpStatus.BAD_REQUEST,
      'Validation failed',
      issues.map((i) => ({
        path: (i.path ?? [])
          .map((p) => (typeof p === 'object' ? p.key : p))
          .join('.'),
        message: i.message,
      })),
    ),
});
