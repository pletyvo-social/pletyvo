import { GroupStamps } from './group-stamps.js';

describe('GroupStamps', () => {
  let now = Date.parse('2026-12-29T10:00:00.000Z');
  const stamps = new GroupStamps({ now: () => now });

  it('gives each word a time of its own, also within a millisecond', () => {
    expect([stamps.next(), stamps.next(), stamps.next()]).toEqual([
      '2026-12-29T10:00:00.000Z',
      '2026-12-29T10:00:00.001Z',
      '2026-12-29T10:00:00.002Z',
    ]);
  });

  it('follows the clock, but never back', () => {
    now += 60_000;
    expect(stamps.next()).toBe('2026-12-29T10:01:00.000Z');
    now -= 30_000;
    expect(stamps.next()).toBe('2026-12-29T10:01:00.001Z');
  });
});
