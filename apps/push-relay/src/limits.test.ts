import { describe, expect, it } from 'vitest';
import { MinuteLimit } from './limits.ts';

const START = 1_800_000_000_000;

describe('MinuteLimit', () => {
  it('lets so many a minute through for each name, then says how long to wait', () => {
    const limit = new MinuteLimit(2);
    expect(limit.wait('a', START)).toBe(0);
    expect(limit.wait('a', START + 1000)).toBe(0);
    expect(limit.wait('a', START + 15_500)).toBe(45);
    expect(limit.wait('b', START + 15_500)).toBe(0);
    expect(limit.wait('a', START + 59_999)).toBe(1);
    expect(limit.wait('a', START + 60_000)).toBe(0);
  });

  it('starts anew when the clock was set back', () => {
    const limit = new MinuteLimit(1);
    expect(limit.wait('a', START)).toBe(0);
    expect(limit.wait('a', START - 3_600_000)).toBe(0);
    expect(limit.wait('a', START - 3_600_000)).toBe(60);
  });
});
