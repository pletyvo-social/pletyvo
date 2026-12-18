import {
  formatRetention,
  retentionOf,
  retentionSchema,
} from './message-retention.js';

describe('retentionSchema', () => {
  it.each([
    ['0', 0],
    ['10m', 10],
    ['1440m', 1440],
    ['1d', 1440],
    ['90d', 129_600],
    ['3650d', 5_256_000],
  ])('reads %s as %d minutes', (value, minutes) => {
    expect(retentionSchema.parse(value)).toBe(minutes);
  });

  it.each(['9m', '3651d', '3h', '07d', '-1d', '', '1.5d', '0d', '0m', '90'])(
    'refuses %j',
    (value) => {
      expect(retentionSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe('formatRetention', () => {
  it.each([
    [null, '0'],
    [0, '0'],
    [1440, '1d'],
    [129_600, '90d'],
    [30, '30m'],
    [1500, '1500m'],
  ])('writes %j as %s', (minutes, value) => {
    expect(formatRetention(minutes)).toBe(value);
  });
});

describe('retentionOf', () => {
  it('stores off as null and anything else as its minutes', () => {
    expect(retentionOf(0)).toBeNull();
    expect(retentionOf(10)).toBe(10);
  });
});
