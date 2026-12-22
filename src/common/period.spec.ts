import { instantRange, startOfDay } from './period.js';

describe('startOfDay', () => {
  it.each([
    ['2026-12-22', '2026-12-21T22:00:00.000Z'],
    ['2026-07-01', '2026-06-30T21:00:00.000Z'],
    // Clocks go forward at the start of this day
    ['2026-04-24', '2026-04-23T22:00:00.000Z'],
    ['2026-04-25', '2026-04-24T21:00:00.000Z'],
    // and back at the end of the day before this one
    ['2026-10-30', '2026-10-29T22:00:00.000Z'],
    ['2026-10-29', '2026-10-28T21:00:00.000Z'],
  ])('%s begins in Egypt at %s', (day, instant) => {
    expect(startOfDay(day).toISOString()).toBe(instant);
  });

  it('includes the last day of a period', () => {
    expect(instantRange({ to: '2026-12-31' })).toEqual({
      gte: undefined,
      lt: new Date('2026-12-31T22:00:00Z'),
    });
    expect(instantRange({})).toBeUndefined();
  });
});
