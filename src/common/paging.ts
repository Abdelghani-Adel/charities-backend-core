import { z } from 'zod';

/** Every list the API returns is paged with these, and answers `{ total, pageSize, items }`. */
export const PAGE_SIZE = 25;

export const pageParam = z.coerce.number().int().min(1).max(100_000).default(1);

export const pageSchema = z.object({ page: pageParam });
export type PageQuery = z.infer<typeof pageSchema>;

export const paging = (page: number) => ({
  skip: (page - 1) * PAGE_SIZE,
  take: PAGE_SIZE,
});
