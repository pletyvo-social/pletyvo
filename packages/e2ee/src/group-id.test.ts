import { describe, expect, it } from 'vitest';
import { isGroupIdOf, makeGroupId } from './index.js';

const OLENA = 'https://a.example/users/olena';
const MALLORY = 'https://a.example/users/mallory';

describe('group ids', () => {
  it('are UUIDs that say whose group it is', () => {
    const id = makeGroupId(OLENA);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(isGroupIdOf(id, OLENA)).toBe(true);
    expect(isGroupIdOf(id.toUpperCase(), OLENA)).toBe(true);
    expect(makeGroupId(OLENA)).not.toBe(id);
  });

  it('are nobody else’s, whatever a server says', () => {
    expect(isGroupIdOf(makeGroupId(OLENA), MALLORY)).toBe(false);
    expect(isGroupIdOf(crypto.randomUUID(), OLENA)).toBe(false);
    expect(isGroupIdOf('not a uuid', OLENA)).toBe(false);
  });

  it('keep their form', () => {
    const id = makeGroupId(OLENA, new Uint8Array(8).fill(7));
    expect(id).toBe('07070707-0707-8707-868d-e9b612e3d114');
  });
});
