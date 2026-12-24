import {
  BadRequestException,
  createParamDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request } from 'express';

/**
 * What to search a list of people for: part of a name, the start of a National
 * ID, or a phone. Sent URI-encoded in the `X-Search` header and not in the query
 * string, since URLs end up in logs.
 */
export function readSearchText(header: string | undefined) {
  let text: string;
  try {
    text = decodeURIComponent(header ?? '').trim();
  } catch {
    throw new BadRequestException('X-Search is not URI-encoded');
  }
  if (text.length > 200) throw new BadRequestException('X-Search is too long');
  return text;
}

export const SearchText = createParamDecorator((_: unknown, ctx) =>
  readSearchText(
    (ctx as ExecutionContext)
      .switchToHttp()
      .getRequest<Request>()
      .get('X-Search'),
  ),
);
