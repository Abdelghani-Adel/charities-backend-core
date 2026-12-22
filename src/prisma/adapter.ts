import { PrismaPg } from '@prisma/adapter-pg';

/**
 * The adapter sends times as UTC clock times without an offset, so the database
 * session must run in UTC too; otherwise PostgreSQL reads them in the server's
 * own time zone and stores them hours off.
 */
export const createAdapter = (connectionString: string | undefined) =>
  new PrismaPg({ connectionString, options: '-c TimeZone=UTC' });
