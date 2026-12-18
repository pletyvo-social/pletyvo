import { isBlocked } from './account-state.js';

describe('isBlocked', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');

  it('is false with no block', () => {
    expect(isBlocked({ blockedUntil: null }, now)).toBe(false);
  });

  it('is true until the block ends', () => {
    expect(isBlocked({ blockedUntil: new Date(now + 1) }, now)).toBe(true);
  });

  it('is false from the instant the block ends', () => {
    expect(isBlocked({ blockedUntil: new Date(now) }, now)).toBe(false);
  });
});
