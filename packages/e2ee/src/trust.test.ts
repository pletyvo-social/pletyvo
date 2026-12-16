import { describe, expect, it } from 'vitest';
import { fromBase64Url } from './bytes.js';
import { classifyRecord, makeTrustMark } from './trust.js';
import { codeOf, counting, testPerson } from './testing.js';
import vectors from './vectors.json' with { type: 'json' };

const alice = testPerson('alice', 0);
const bob = testPerson('bob', 100);
const carol = testPerson('carol', 200);

describe('trust mark', () => {
  const mark = makeTrustMark(alice.keys.trustKey, bob.record);

  it('is 32 bytes that only the same trust key makes again', () => {
    expect(mark).toHaveLength(32);
    expect(makeTrustMark(alice.keys.trustKey, bob.record)).toEqual(mark);
    expect(makeTrustMark(carol.keys.trustKey, bob.record)).not.toEqual(mark);
  });

  it('is about one actor, key version and signing key', () => {
    const { record } = bob;
    for (const other of [
      { ...record, actor: carol.actor },
      { ...record, keyVersion: 2 },
      { ...record, signingKey: carol.record.signingKey },
    ])
      expect(makeTrustMark(alice.keys.trustKey, other)).not.toEqual(mark);
  });

  it('needs a 32-byte trust key', async () => {
    expect(await codeOf(() => makeTrustMark(counting(31), bob.record))).toBe(
      'invalid_input',
    );
  });

  it('matches the fixed vector', () => {
    expect(mark).toEqual(fromBase64Url(vectors.trustMark));
  });
});

describe('what a record is to a device', () => {
  const trustKey = alice.keys.trustKey;
  const mark = makeTrustMark(trustKey, bob.record);

  it('trusted: a mark of the person`s own for this very record', () => {
    expect(
      classifyRecord(trustKey, bob.record, [{ keyVersion: 1, mark }]),
    ).toBe('trusted');
  });

  it('first contact: no mark about this person at all', () => {
    expect(classifyRecord(trustKey, bob.record, [])).toBe('first_contact');
  });

  it('changed: marked under key version 1, and this record is version 2', () => {
    const reset = testPerson('bob', 150, 2);
    expect(
      classifyRecord(trustKey, reset.record, [{ keyVersion: 1, mark }]),
    ).toBe('changed');
  });

  it('still trusted: the old version after the new one was accepted too', () => {
    const reset = testPerson('bob', 150, 2);
    const marks = [
      { keyVersion: 1, mark },
      { keyVersion: 2, mark: makeTrustMark(trustKey, reset.record) },
    ];
    expect(classifyRecord(trustKey, bob.record, marks)).toBe('trusted');
    expect(classifyRecord(trustKey, reset.record, marks)).toBe('trusted');
  });

  it('changed: the same version under another signing key', () => {
    const impostor = { ...bob.record, signingKey: carol.record.signingKey };
    expect(classifyRecord(trustKey, impostor, [{ keyVersion: 1, mark }])).toBe(
      'changed',
    );
  });

  it('changed, never trusted: a forged mark of random bytes', () => {
    expect(
      classifyRecord(trustKey, bob.record, [
        { keyVersion: 1, mark: counting(32, 9) },
      ]),
    ).toBe('changed');
  });

  it('changed, never trusted: a mark made under someone else`s trust key', () => {
    const foreign = makeTrustMark(carol.keys.trustKey, bob.record);
    expect(
      classifyRecord(trustKey, bob.record, [{ keyVersion: 1, mark: foreign }]),
    ).toBe('changed');
  });
});
