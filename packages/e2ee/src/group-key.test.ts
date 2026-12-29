import { describe, expect, it } from 'vitest';
import {
  type AccountRecord,
  buildAccountRecord,
  hybridSign,
} from './account.js';
import {
  createGroupKey,
  type GroupKeyEnvelope,
  groupKeyBytes,
  groupKeyFromJson,
  groupKeyToJson,
  groupWrapFromJson,
  groupWrapToJson,
  openGroupKey,
  pickGroupKey,
} from './group-key.js';
import { codeOf, flip, hex, testPerson } from './testing.js';
import vectors from './vectors.json' with { type: 'json' };

const GROUP = '0193c1a0-0000-7000-8000-00000000aaaa';
const OTHER_GROUP = '0193c1a0-0000-7000-8000-00000000bbbb';
const alice = testPerson('alice', 0);
const bob = testPerson('bob', 100);
const carol = testPerson('carol', 200);

const make = (
  options: {
    members?: (typeof alice)[];
    createdAt?: Date;
    keyId?: string;
    roster?: number;
  } = {},
) =>
  createGroupKey({
    groupId: GROUP,
    creator: alice,
    roster: options.roster ?? 3,
    members: (options.members ?? [carol, alice, bob]).map((p) => p.record),
    createdAt: options.createdAt,
    keyId: options.keyId,
  });
const open = (
  made: Awaited<ReturnType<typeof make>>,
  self: typeof alice,
  change: Partial<Parameters<typeof openGroupKey>[2]> = {},
) =>
  openGroupKey(
    made.envelope,
    made.wraps[
      made.envelope.members.findIndex(({ member }) => member === self.actor)
    ],
    { groupId: GROUP, self, creatorRecord: alice.record, ...change },
  );
const list = (...people: (typeof alice)[]) =>
  people.map(({ actor, keyVersion }) => ({ member: actor, keyVersion }));

describe('group key', () => {
  it('opens for every member, each with their own wrap alone', async () => {
    const made = await make();
    expect(made.chatKey).toHaveLength(32);
    for (const person of [alice, bob, carol])
      expect(await open(made, person)).toEqual(made.chatKey);
  });

  it('names its members in a fixed order, and the number of their list', async () => {
    const { envelope } = await make();
    expect(envelope.members.map(({ member }) => member)).toEqual([
      alice.actor,
      bob.actor,
      carol.actor,
    ]);
    expect(envelope).toMatchObject({ v: 1, groupId: GROUP, roster: 3 });
  });

  it('takes 100 people and no more', async () => {
    const people = Array.from({ length: 100 }, (_, i) =>
      buildAccountRecord(bob.keys, `https://b.example/users/p${i}`, 1),
    );
    const make = (members: AccountRecord[]) =>
      createGroupKey({ groupId: GROUP, creator: alice, roster: 1, members });
    const { envelope, wraps } = await make([
      alice.record,
      ...people.slice(1),
    ]);
    expect(envelope.members).toHaveLength(100);
    expect(wraps).toHaveLength(100);
    expect(await codeOf(() => make([alice.record, ...people]))).toBe(
      'invalid_input',
    );
  });

  it('refuses a creator who is not a member, a person twice, a forged record', async () => {
    const forged = { ...bob.record, signature: flip(bob.record.signature, 9) };
    const attempt = (members: (typeof alice.record)[]) =>
      codeOf(() =>
        createGroupKey({ groupId: GROUP, creator: alice, roster: 1, members }),
      );
    expect(await attempt([bob.record, carol.record])).toBe('invalid_input');
    expect(await attempt([alice.record, bob.record, bob.record])).toBe(
      'invalid_input',
    );
    expect(await attempt([alice.record, forged])).toBe('record_invalid');
  });

  it('does not open in another group, or with a wrap that is not the one signed', async () => {
    const made = await make();
    expect(await codeOf(() => open(made, bob, { groupId: OTHER_GROUP }))).toBe(
      'envelope_invalid',
    );
    const [first, second, third] = made.wraps;
    expect(
      await codeOf(() =>
        open({ ...made, wraps: [second, first, third] }, alice),
      ),
    ).toBe('envelope_invalid');
  });

  it('does not open once its list of members or its number was changed', async () => {
    const made = await make();
    const changed = (change: Partial<GroupKeyEnvelope>) =>
      codeOf(() =>
        open({ ...made, envelope: { ...made.envelope, ...change } }, alice),
      );
    expect(await changed({ roster: 4 })).toBe('envelope_invalid');
    expect(await changed({ members: made.envelope.members.slice(0, 2) })).toBe(
      'envelope_invalid',
    );
  });

  it('opens only under the record of who made it, and only if they are a member', async () => {
    const made = await make();
    expect(
      await codeOf(() => open(made, bob, { creatorRecord: carol.record })),
    ).toBe('envelope_invalid');
    const outsider = {
      ...made.envelope,
      creator: 'https://m.example/users/mallory',
    };
    const mallory = testPerson('mallory', 50);
    expect(
      await codeOf(() =>
        open(
          {
            ...made,
            envelope: {
              ...outsider,
              signature: hybridSign(mallory.keys, groupKeyBytes(outsider)),
            },
          },
          bob,
          { creatorRecord: mallory.record },
        ),
      ),
    ).toBe('envelope_invalid');
  });

  it('says when it was made for keys the person has replaced', async () => {
    const made = await make();
    const bobAgain = { ...testPerson('bob', 101, 2) };
    expect(await codeOf(() => open(made, bobAgain))).toBe('wrong_key_version');
  });

  it('comes back the same from JSON', async () => {
    const made = await make();
    expect(
      groupKeyFromJson(
        JSON.parse(JSON.stringify(groupKeyToJson(made.envelope))),
      ),
    ).toEqual(made.envelope);
    expect(groupWrapFromJson(groupWrapToJson(made.wraps[0]))).toEqual(
      made.wraps[0],
    );
    expect(await codeOf(() => groupKeyFromJson({ v: 1 }))).toBe(
      'envelope_invalid',
    );
    expect(
      await codeOf(() =>
        groupKeyFromJson({ ...groupKeyToJson(made.envelope), v: 2 }),
      ),
    ).toBe('unsupported_version');
  });
});

describe('which group key to send with', () => {
  it('takes only a key of exactly these members with exactly these keys', async () => {
    const { envelope } = await make({ members: [alice, bob] });
    expect(pickGroupKey([envelope], list(bob, alice))).toBe(envelope);
    expect(pickGroupKey([envelope], list(alice, bob, carol))).toBeNull();
    expect(pickGroupKey([envelope], list(alice))).toBeNull();
    expect(
      pickGroupKey([envelope], list(alice, { ...bob, keyVersion: 2 })),
    ).toBeNull();
  });

  it('is the same on every device when two were made at once', async () => {
    const early = await make({ createdAt: new Date('2026-12-29T10:00:00Z') });
    const createdAt = new Date('2026-12-29T10:00:01Z');
    const low = await make({
      createdAt,
      keyId: '0193c1a0-0000-7000-8000-000000000001',
    });
    const high = await make({
      createdAt,
      keyId: '0193c1a0-0000-7000-8000-000000000002',
    });
    const all = [high.envelope, early.envelope, low.envelope];
    const everyone = list(alice, bob, carol);
    expect(pickGroupKey(all, everyone)).toBe(high.envelope);
    expect(pickGroupKey(all.toReversed(), everyone)).toBe(high.envelope);
  });
});

describe('the fixed vector', () => {
  it('opens to the stored chat key', async () => {
    const stored = vectors.groupKey;
    const chatKey = await openGroupKey(
      groupKeyFromJson(stored.envelope),
      groupWrapFromJson(stored.bobWrap),
      { groupId: stored.groupId, self: bob, creatorRecord: alice.record },
    );
    expect(hex(chatKey)).toBe(stored.chatKey);
  });
});
