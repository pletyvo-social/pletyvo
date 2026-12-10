import { durationMs } from './duration.js';

describe('durationMs', () => {
  it.each([
    ['250ms', 250],
    ['30s', 30_000],
    ['15m', 900_000],
    ['2h', 7_200_000],
    ['7d', 604_800_000],
  ])('%s is %i ms', (value, ms) => {
    expect(durationMs(value)).toBe(ms);
  });

  it.each(['', '15', 'm', '1.5h', '-1d', '1w'])('refuses %j', (value) => {
    expect(() => durationMs(value)).toThrow('expected a duration');
  });
});
