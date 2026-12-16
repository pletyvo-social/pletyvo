import { describe, expect, it } from 'vitest';
import { safetyCode } from './safety-code.js';
import { testPerson } from './testing.js';
import vectors from './vectors.json' with { type: 'json' };

const alice = testPerson('alice', 0);
const bob = testPerson('bob', 100);
const carol = testPerson('carol', 200);

describe('safety code', () => {
  const code = safetyCode(alice.record, bob.record);

  it('is 12 groups of 5 digits', () => {
    expect(code).toMatch(/^(\d{5} ){11}\d{5}$/);
  });

  it('is the same whoever of the two works it out', () => {
    expect(safetyCode(bob.record, alice.record)).toBe(code);
  });

  it('changes when either signing key does', () => {
    const swapped = { ...bob.record, signingKey: carol.record.signingKey };
    expect(safetyCode(alice.record, swapped)).not.toBe(code);
    expect(
      safetyCode(
        { ...alice.record, signingKey: carol.record.signingKey },
        bob.record,
      ),
    ).not.toBe(code);
  });

  it('is of these two people, not of their keys alone', () => {
    expect(
      safetyCode(alice.record, { ...bob.record, actor: carol.actor }),
    ).not.toBe(code);
  });

  it('matches the fixed vector', () => {
    expect(code).toBe(vectors.safetyCode);
  });
});
