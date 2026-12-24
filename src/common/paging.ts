import { z } from 'zod';

/** Every list the API returns is paged with these, and answers `{ total, pageSize, items }`. */
export const PAGE_SIZE = 25;

export const pageParam = z.coerce.number().int().min(1).max(100_000).default(1);

/** How many rows a page has: what the user chose, or the most there can be, to print a list. */
export const sizeParam = z.coerce
  .number()
  .int()
  .min(1)
  .max(1000)
  .default(PAGE_SIZE);

export const pageSchema = z.object({ page: pageParam, size: sizeParam });
export type PageQuery = z.infer<typeof pageSchema>;

export const paging = (page: number, size: number) => ({
  skip: (page - 1) * size,
  take: size,
});
