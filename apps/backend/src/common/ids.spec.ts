import { z } from 'zod';
import { newId, newIdAfter } from './ids.js';

describe('newIdAfter', () => {
  const uuidV7 = z.uuid({ version: 'v7' });

  it('is a new id when there is none before it', () => {
    expect(uuidV7.safeParse(newIdAfter(null)).success).toBe(true);
  });

  it('sorts after the id before it, however fast they are made', () => {
    let previous = newId();
    for (let made = 0; made < 5000; made++) {
      const next = newIdAfter(previous);
      expect(next > previous).toBe(true);
      previous = next;
    }
    expect(uuidV7.safeParse(previous).success).toBe(true);
  });

  it('sorts after an id from a clock that runs ahead', () => {
    // An hour from now, as another instance with a fast clock would make it.
    const ahead = (Date.now() + 3_600_000).toString(16).padStart(12, '0');
    const previous = `${ahead.slice(0, 8)}-${ahead.slice(8)}-7fff-bfff-ffffffffffff`;

    const next = newIdAfter(previous);

    expect(next > previous).toBe(true);
    expect(uuidV7.safeParse(next).success).toBe(true);
    // One millisecond on, not a jump.
    expect(parseInt(next.replace('-', '').slice(0, 12), 16)).toBe(
      parseInt(ahead, 16) + 1,
    );
  });
});
