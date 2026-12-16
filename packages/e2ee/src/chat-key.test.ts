import { describe, expect, it } from 'vitest';
import { hybridSign } from './account.js';
import {
  type ChatKeyEnvelope,
  createChatKey,
  envelopeBytes,
  envelopeFromJson,
  envelopeToJson,
  openChatKey,
  pickSendKey,
} from './chat-key.js';
import { codeOf, flip, hex, testPerson, unhex } from './testing.js';
import vectors from './vectors.json' with { type: 'json' };

const alice = testPerson('alice', 0);
const bob = testPerson('bob', 100);
const carol = testPerson('carol', 200);

const asAlice = { self: alice, other: bob.actor, creatorRecord: alice.record };
const asBob = { self: bob, other: alice.actor, creatorRecord: alice.record };

const make = (
  options: { keyId?: string; createdAt?: Date; to?: typeof bob } = {},
) =>
  createChatKey({
    creator: alice,
    members: [alice.record, (options.to ?? bob).record],
    keyId: options.keyId,
    createdAt: options.createdAt,
  });

/** `envelope` changed and signed again by `signer`: what a creator could forge. */
const resigned = (
  envelope: ChatKeyEnvelope,
  signer = alice,
): ChatKeyEnvelope => ({
  ...envelope,
  signature: hybridSign(signer.keys, envelopeBytes(envelope)),
});

describe('chat key envelope', () => {
  it('gives both members the same 32-byte key', async () => {
    const { chatKey, envelope } = await make();
    expect(chatKey).toHaveLength(32);
    expect(await openChatKey(envelope, asAlice)).toEqual(chatKey);
    expect(await openChatKey(envelope, asBob)).toEqual(chatKey);
  });

  it('names its creator, the time, and one wrap per member in a fixed order', async () => {
    const createdAt = new Date('2026-12-16T12:00:00.000Z');
    const keyId = '0193c1a0-0000-7000-8000-000000000001';
    const { envelope } = await make({ keyId, createdAt });
    expect(envelope).toMatchObject({
      v: 1,
      keyId,
      creator: alice.actor,
      creatorKeyVersion: 1,
      createdAt: '2026-12-16T12:00:00.000Z',
    });
    expect(envelope.wraps.map((wrap) => wrap.member)).toEqual([
      alice.actor,
      bob.actor,
    ]);
    const other = await createChatKey({
      creator: bob,
      members: [bob.record, alice.record],
    });
    expect(other.envelope.wraps.map((wrap) => wrap.member)).toEqual([
      alice.actor,
      bob.actor,
    ]);
    for (const wrap of envelope.wraps) {
      expect(wrap.keyVersion).toBe(1);
      expect(wrap.kem).toHaveLength(1120);
      expect(wrap.wrapped).toHaveLength(60);
    }
    expect(envelope.signature).toHaveLength(3373);
  });

  it('makes a new key, key id and time by itself', async () => {
    const one = await make();
    const two = await make();
    expect(one.chatKey).not.toEqual(two.chatKey);
    expect(one.envelope.keyId).not.toBe(two.envelope.keyId);
    expect(one.envelope.keyId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(Date.parse(one.envelope.createdAt)).toBeGreaterThan(
      Date.now() - 60_000,
    );
  });

  it('goes through JSON and still opens, under 16 KiB', async () => {
    const { chatKey, envelope } = await make();
    const text = JSON.stringify(envelopeToJson(envelope));
    expect(text.length).toBeLessThan(16384);
    const back = envelopeFromJson(JSON.parse(text));
    expect(back).toEqual(envelope);
    expect(await openChatKey(back, asBob)).toEqual(chatKey);
  });

  it('refuses to be made for one person, for strangers to the creator, or with a record that does not verify', async () => {
    const invalid = (members: [typeof alice.record, typeof alice.record]) =>
      codeOf(() => createChatKey({ creator: alice, members }));
    expect(await invalid([alice.record, alice.record])).toBe('invalid_input');
    expect(await invalid([bob.record, carol.record])).toBe('invalid_input');
    expect(
      await invalid([alice.record, { ...bob.record, keyVersion: 2 }]),
    ).toBe('record_invalid');
    expect(
      await codeOf(() =>
        createChatKey({
          creator: { ...alice, keyVersion: 2 },
          members: [alice.record, bob.record],
        }),
      ),
    ).toBe('invalid_input');
  });
});

describe('opening a chat key someone tampered with', () => {
  it('refuses a change to any signed field', async () => {
    const { envelope } = await make();
    const [first, second] = envelope.wraps;
    const changed: ChatKeyEnvelope[] = [
      { ...envelope, keyId: '0193c1a0-0000-7000-8000-00000000ffff' },
      { ...envelope, createdAt: '2027-01-01T00:00:00.000Z' },
      { ...envelope, creatorKeyVersion: 2 },
      { ...envelope, wraps: [first, { ...second, keyVersion: 2 }] },
      { ...envelope, wraps: [first, { ...second, kem: flip(second.kem, 5) }] },
      {
        ...envelope,
        wraps: [first, { ...second, wrapped: flip(second.wrapped, 20) }],
      },
      { ...envelope, wraps: [{ ...first, kem: flip(first.kem, 5) }, second] },
      { ...envelope, signature: flip(envelope.signature, 0) },
      { ...envelope, signature: flip(envelope.signature, 100) },
    ];
    for (const [index, forged] of changed.entries())
      expect(await codeOf(() => openChatKey(forged, asBob)), `#${index}`).toBe(
        'envelope_invalid',
      );
  });

  it('refuses another creator, whoever`s record comes with it', async () => {
    const { envelope } = await make();
    const forged = { ...envelope, creator: bob.actor };
    expect(await codeOf(() => openChatKey(forged, asBob))).toBe(
      'envelope_invalid',
    );
    expect(
      await codeOf(() =>
        openChatKey(forged, { ...asBob, creatorRecord: bob.record }),
      ),
    ).toBe('envelope_invalid');
  });

  it('refuses an envelope signed by someone who is not its creator', async () => {
    const { envelope } = await make();
    const forged = resigned(envelope, carol);
    expect(await codeOf(() => openChatKey(forged, asBob))).toBe(
      'envelope_invalid',
    );
    expect(
      await codeOf(() =>
        openChatKey(forged, { ...asBob, creatorRecord: carol.record }),
      ),
    ).toBe('envelope_invalid');
  });

  it('refuses a creator`s record that does not verify itself', async () => {
    const { envelope } = await make();
    const broken = {
      ...alice.record,
      encryptionKey: carol.record.encryptionKey,
    };
    expect(
      await codeOf(() =>
        openChatKey(envelope, { ...asBob, creatorRecord: broken }),
      ),
    ).toBe('envelope_invalid');
  });

  it('refuses a wrap taken from the creator`s chat with someone else', async () => {
    const { envelope } = await make();
    const withCarol = await make({ to: carol });
    const forged = resigned({
      ...envelope,
      wraps: [envelope.wraps[0], withCarol.envelope.wraps[1]],
    });
    expect(await codeOf(() => openChatKey(forged, asBob))).toBe(
      'envelope_invalid',
    );
  });

  it('refuses a wrap from another of the same two people`s keys, even signed again', async () => {
    const one = await make();
    const two = await make();
    const forged = resigned({
      ...one.envelope,
      wraps: [one.envelope.wraps[0], two.envelope.wraps[1]],
    });
    expect(await openChatKey(forged, asAlice)).toEqual(one.chatKey);
    expect(await codeOf(() => openChatKey(forged, asBob))).toBe(
      'envelope_invalid',
    );
  });

  it('refuses a wrap that another creator made for the same member', async () => {
    const fromCarol = await createChatKey({
      creator: carol,
      members: [carol.record, bob.record],
      keyId: '0193c1a0-0000-7000-8000-000000000002',
    });
    const mine = await make({ keyId: '0193c1a0-0000-7000-8000-000000000002' });
    const forged = resigned({
      ...mine.envelope,
      wraps: [mine.envelope.wraps[0], fromCarol.envelope.wraps[0]],
    });
    expect(forged.wraps[1].member).toBe(bob.actor);
    expect(await codeOf(() => openChatKey(forged, asBob))).toBe(
      'envelope_invalid',
    );
  });

  it('refuses when the other person is not who the envelope says', async () => {
    const { envelope } = await make();
    expect(
      await codeOf(() =>
        openChatKey(envelope, { ...asBob, other: carol.actor }),
      ),
    ).toBe('envelope_invalid');
  });

  it('is shut to someone who is not a member', async () => {
    const { envelope } = await make();
    expect(
      await codeOf(() =>
        openChatKey(envelope, {
          self: carol,
          other: alice.actor,
          creatorRecord: alice.record,
        }),
      ),
    ).toBe('envelope_invalid');
  });

  it('says so when it was wrapped to keys the member no longer has', async () => {
    const { envelope } = await make();
    const reset = testPerson('bob', 150, 2);
    expect(
      await codeOf(() => openChatKey(envelope, { ...asBob, self: reset })),
    ).toBe('wrong_key_version');
  });

  it('stays shut for the right key version with the wrong keys', async () => {
    const { envelope } = await make();
    const wrong = { ...bob, keys: carol.keys };
    expect(
      await codeOf(() => openChatKey(envelope, { ...asBob, self: wrong })),
    ).toBe('envelope_invalid');
  });
});

describe('envelope JSON', () => {
  it('refuses another version and wrong shapes', async () => {
    const { envelope } = await make();
    const json = envelopeToJson(envelope);
    expect(await codeOf(() => envelopeFromJson({ ...json, v: 2 }))).toBe(
      'unsupported_version',
    );
    const [first, second] = json.wraps;
    for (const [index, wrong] of [
      { ...json, keyId: 'nope' },
      { ...json, createdAt: 'yesterday' },
      { ...json, createdAt: '2026-12-16T12:00:00Z' },
      { ...json, creator: '' },
      { ...json, creatorKeyVersion: 0 },
      { ...json, wraps: [first] },
      { ...json, wraps: [first, second, second] },
      { ...json, wraps: [second, first] },
      { ...json, wraps: [first, first] },
      { ...json, wraps: [first, { ...second, kem: second.kem.slice(4) }] },
      { ...json, wraps: [first, { ...second, wrapped: 'a+b' }] },
      { ...json, signature: json.signature.slice(4) },
      { ...json, v: undefined },
      null,
      [],
    ].entries())
      expect(await codeOf(() => envelopeFromJson(wrong)), `#${index}`).toBe(
        'envelope_invalid',
      );
  });

  it('reads a key id in capitals as the same key', async () => {
    const { envelope } = await make();
    const json = envelopeToJson(envelope);
    const back = envelopeFromJson({ ...json, keyId: json.keyId.toUpperCase() });
    expect(back.keyId).toBe(envelope.keyId);
    expect(await openChatKey(back, asBob)).toHaveLength(32);
  });
});

describe('which key to send with', () => {
  const current = { [alice.actor]: 1, [bob.actor]: 1 };
  const at = (time: string, keyId: string) =>
    make({ createdAt: new Date(time), keyId }).then(({ envelope }) => envelope);

  it('two keys made at the same moment: both devices pick the greater key id', async () => {
    const low = await at(
      '2026-12-16T12:00:00.000Z',
      '0193c1a0-0000-7000-8000-00000000000a',
    );
    const high = await at(
      '2026-12-16T12:00:00.000Z',
      '0193c1a0-0000-7000-8000-00000000000b',
    );
    expect(pickSendKey([low, high], current)).toBe(high);
    expect(pickSendKey([high, low], current)).toBe(high);
  });

  it('otherwise the one made last, by its signed time', async () => {
    const old = await at(
      '2026-12-16T12:00:00.000Z',
      '0193c1a0-0000-7000-8000-00000000000f',
    );
    const recent = await at(
      '2026-12-16T12:00:00.001Z',
      '0193c1a0-0000-7000-8000-000000000001',
    );
    expect(pickSendKey([old, recent], current)).toBe(recent);
    expect(pickSendKey([recent, old], current)).toBe(recent);
  });

  it('never one wrapped to keys a member no longer has', async () => {
    const forOldKeys = await at(
      '2026-12-16T12:00:00.000Z',
      '0193c1a0-0000-7000-8000-00000000000a',
    );
    const afterReset = { [alice.actor]: 1, [bob.actor]: 2 };
    expect(pickSendKey([forOldKeys], afterReset)).toBeNull();
    const reset = testPerson('bob', 150, 2);
    const { envelope: forNewKeys } = await createChatKey({
      creator: alice,
      members: [alice.record, reset.record],
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
    });
    expect(pickSendKey([forOldKeys, forNewKeys], afterReset)).toBe(forNewKeys);
  });

  it('none when there is no key, or the members are unknown', async () => {
    expect(pickSendKey([], current)).toBeNull();
    const envelope = await at(
      '2026-12-16T12:00:00.000Z',
      '0193c1a0-0000-7000-8000-00000000000a',
    );
    expect(pickSendKey([envelope], { [alice.actor]: 1 })).toBeNull();
  });
});

describe('the fixed vector', () => {
  it('opens for both people to the stored chat key', async () => {
    const stored = vectors.chatKey;
    const envelope = envelopeFromJson(stored.envelope);
    expect(hex(alice.root)).toBe(stored.aliceRoot);
    expect(hex(bob.root)).toBe(stored.bobRoot);
    expect(await openChatKey(envelope, asAlice)).toEqual(unhex(stored.chatKey));
    expect(await openChatKey(envelope, asBob)).toEqual(unhex(stored.chatKey));
  });
});
