import { z } from 'zod';

/** Two calendar days in Egypt, both included; either may be left out. */
export const periodFields = {
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
};
export interface Period {
  from?: string;
  to?: string;
}

/** Filter for a column that holds a day. */
export function dateRange({ from, to }: Period) {
  if (!from && !to) return undefined;
  return { gte: from && utcMidnight(from), lte: to && utcMidnight(to) };
}

/** Filter for a column that holds a moment. */
export function instantRange({ from, to }: Period) {
  if (!from && !to) return undefined;
  return { gte: from && startOfDay(from), lt: to && startOfDay(nextDay(to)) };
}

const utcMidnight = (day: string) => new Date(`${day}T00:00:00Z`);

const nextDay = (day: string) =>
  new Date(utcMidnight(day).getTime() + 86_400_000).toISOString().slice(0, 10);

const HOUR = 3_600_000;
const offsetFormat = new Intl.DateTimeFormat('en', {
  timeZone: 'Africa/Cairo',
  timeZoneName: 'longOffset',
});

/**
 * When a day begins in Egypt, which is 2 or 3 hours ahead of UTC. The offset is
 * read 3 hours early: the clocks change at midnight, and that is the last
 * moment sure to come before it in spring and after it in autumn.
 */
export function startOfDay(day: string) {
  const midnight = utcMidnight(day).getTime();
  const offset = offsetFormat
    .formatToParts(midnight - 3 * HOUR)
    .find((part) => part.type === 'timeZoneName')!.value;
  return new Date(midnight - Number(offset.slice(4, 6)) * HOUR);
}
