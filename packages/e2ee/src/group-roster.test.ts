import { describe, expect, it } from 'vitest';
import type { AccountRecord } from './account.js';
import { fromBase64Url } from './bytes.js';
import { createGroupKey } from './group-key.js';
import {
  GROUP_INVITE_PROFILE_BYTES,
  GROUP_PROFILE_BYTES,
  type GroupProfile,
  groupDepartureFromJson,
  groupDepartureToJson,
  groupInviteFromJson,
  groupInviteToJson,
  inviteSpent,
  openGroupProfile,
  openInviteProfile,
  sealGroupProfile,
  sealInviteProfile,
  signGroupDeparture,
  signGroupInvite,
  signGroupProfile,
  verifyGroupDeparture,
  verifyGroupInvite,
} from './group-roster.js';
import { codeOf, counting, testPerson, unhex } from './testing.js';
import vectors from './vectors.json' with { type: 'json' };

const GROUP = '0193c1a0-0000-7000-8000-00000000aaaa';
const OTHER = '0193c1a0-0000-7000-8000-00000000bbbb';
const KEY = '0193c1a0-0000-7000-8000-000000000001';
const NEXT_KEY = '0193c1a0-0000-7000-8000-000000000002';
const alice = testPerson('alice', 0);
const bob = testPerson('bob', 100);
const bobAgain = testPerson('bob', 101, 2);
const chatKey = counting(32, 7);
const nextChatKey = counting(32, 9);
const profile = {
  name: 'Надвечір’я 🧶',
  avatar: 'data:image/webp;base64,UklGRg==',
};
const records =
  (...list: AccountRecord[]) =>
  (version: number) =>
    list.find((record) => record.keyVersion === version);
const signed = (by = alice, number = 1, what: GroupProfile = profile) =>
  signGroupProfile({ groupId: GROUP, owner: by, number, profile: what });
const seal = (
  what: ReturnType<typeof signed>,
  key = { chatKey, keyId: KEY },
) => sealGroupProfile({ groupId: GROUP, ...key, signed: what });
const open = (ciphertext: Uint8Array, key = { chatKey, keyId: KEY }) =>
  openGroupProfile({
    groupId: GROUP,
    ...key,
    owner: alice.actor,
    recordOf: records(alice.record),
    ciphertext,
  });

describe("a group's name and picture", () => {
  it('opens as its owner wrote it, with its number', async () => {
    const opened = await open(await seal(signed(alice, 4)));
    expect(opened).toMatchObject({ number: 4, profile });
  });

  it('goes on under a new key with its owner’s signature, sealed by any member', async () => {
    const opened = await open(await seal(signed()));
    const key = { chatKey: nextChatKey, keyId: NEXT_KEY };
    const again = await open(await seal(opened.signed, key), key);
    expect(again.profile).toEqual(profile);
  });

  it('is nobody’s but the owner’s to write', async () => {
    const forged = await seal(signed({ ...bob, actor: alice.actor }));
    expect(await codeOf(() => open(forged))).toBe('group_invalid');
    expect(await codeOf(async () => open(await seal(signed(bobAgain))))).toBe(
      'group_invalid',
    );
  });

  it('has a few sizes only, up to the largest picture', async () => {
    const small = await seal(
      signed(alice, 1, { name: 'a', avatar: null }),
    );
    const largest = await seal(
      signed(alice, 1, {
        name: '🧶'.repeat(40),
        avatar:
          'data:image/jpeg;base64,' +
          'A'.repeat(65536 - 'data:image/jpeg;base64,'.length),
      }),
    );
    expect(GROUP_PROFILE_BYTES).toContain(small.length);
    expect(GROUP_PROFILE_BYTES).toContain(largest.length);
    expect((await open(largest)).profile.avatar).toHaveLength(65536);
  });

  it('refuses no name, one too long, and a picture that is a link', async () => {
    for (const bad of [
      { name: ' ', avatar: null },
      { name: 'a'.repeat(81), avatar: null },
      { name: 'a', avatar: 'https://track.example/a.png' },
      { name: 'a', avatar: 'data:image/svg+xml;base64,AAAA' },
    ])
      expect(await codeOf(() => signed(alice, 1, bad))).toBe('invalid_input');
  });

  it('shows to an invited person, and to nobody else', async () => {
    const sealed = await sealInviteProfile({
      groupId: GROUP,
      member: bob.record,
      signed: signed(),
    });
    expect(GROUP_INVITE_PROFILE_BYTES).toContain(sealed.length);
    const as = (self: typeof bob) =>
      openInviteProfile({
        groupId: GROUP,
        self,
        owner: alice.actor,
        recordOf: records(alice.record),
        sealed,
      });
    expect((await as(bob)).profile).toEqual(profile);
    expect(await codeOf(() => as(testPerson('carol', 200)))).toBe(
      'decrypt_failed',
    );
  });
});

describe('an invitation', () => {
  const invite = (roster = 3) =>
    signGroupInvite({
      groupId: GROUP,
      owner: alice,
      member: bob.record,
      roster,
    });
  const check = {
    groupId: GROUP,
    ownerRecord: alice.record,
    memberRecord: bob.record,
  };

  it('holds for this group, this owner and exactly these keys', () => {
    const made = invite();
    expect(verifyGroupInvite(made, check)).toBe(true);
    expect(verifyGroupInvite(made, { ...check, groupId: OTHER })).toBe(false);
    expect(
      verifyGroupInvite(made, { ...check, memberRecord: bobAgain.record }),
    ).toBe(false);
    // The same version with other keys: what a server would swap in.
    expect(
      verifyGroupInvite(made, {
        ...check,
        memberRecord: testPerson('bob', 150).record,
      }),
    ).toBe(false);
    expect(
      verifyGroupInvite(made, { ...check, ownerRecord: bob.record }),
    ).toBe(false);
    expect(verifyGroupInvite({ ...made, roster: 9 }, check)).toBe(false);
  });

  it('comes back the same from JSON', async () => {
    const made = invite();
    expect(groupInviteFromJson(groupInviteToJson(made))).toEqual(made);
    expect(await codeOf(() => groupInviteFromJson(null))).toBe('group_invalid');
  });

  it('is spent once a key had the person and a later one did not', async () => {
    const key = async (roster: number, ...people: (typeof alice)[]) =>
      (
        await createGroupKey({
          groupId: GROUP,
          creator: alice,
          roster,
          members: people.map((person) => person.record),
        })
      ).envelope;
    const before = await key(3, alice);
    const joined = await key(4, alice, bob);
    const removed = await key(5, alice);
    expect(inviteSpent(invite(3), [before])).toBe(false);
    expect(inviteSpent(invite(3), [joined, before])).toBe(false);
    expect(inviteSpent(invite(3), [removed, joined, before])).toBe(true);
    // Invited again after the removal: a new invitation, not spent.
    expect(inviteSpent(invite(5), [removed, joined, before])).toBe(false);
  });
});

describe('a departure', () => {
  const leave = (by = bob) =>
    signGroupDeparture({
      groupId: GROUP,
      by,
      member: bob.actor,
      memberKeyVersion: 1,
    });

  it('is provably of who signed it', () => {
    const check = { groupId: GROUP, byRecord: bob.record };
    expect(verifyGroupDeparture(leave(), check)).toBe(true);
    expect(
      verifyGroupDeparture(leave(alice), {
        ...check,
        byRecord: alice.record,
      }),
    ).toBe(true);
    expect(verifyGroupDeparture(leave(alice), check)).toBe(false);
    expect(verifyGroupDeparture(leave(), { ...check, groupId: OTHER })).toBe(
      false,
    );
    expect(
      verifyGroupDeparture({ ...leave(), member: alice.actor }, check),
    ).toBe(false);
  });

  it('comes back the same from JSON', async () => {
    const made = leave();
    expect(groupDepartureFromJson(groupDepartureToJson(made))).toEqual(made);
    expect(await codeOf(() => groupDepartureFromJson({}))).toBe(
      'group_invalid',
    );
  });
});

describe('the fixed vectors', () => {
  it('open to the stored name, for a member and for an invited person', async () => {
    const stored = vectors.groupProfile;
    const common = {
      groupId: stored.groupId,
      owner: alice.actor,
      recordOf: records(alice.record),
    };
    const opened = await openGroupProfile({
      ...common,
      chatKey: unhex(stored.chatKey),
      keyId: stored.keyId,
      ciphertext: fromBase64Url(stored.ciphertext),
    });
    expect(opened).toMatchObject({
      number: stored.number,
      profile: stored.profile,
    });
    const invited = await openInviteProfile({
      ...common,
      self: bob,
      sealed: fromBase64Url(stored.sealedToBob),
    });
    expect(invited).toEqual(opened);
  });

  it('verify as the stored invitation and departure', () => {
    expect(
      verifyGroupInvite(groupInviteFromJson(vectors.groupInvite), {
        groupId: GROUP,
        ownerRecord: alice.record,
        memberRecord: bob.record,
      }),
    ).toBe(true);
    expect(
      verifyGroupDeparture(groupDepartureFromJson(vectors.groupDeparture), {
        groupId: GROUP,
        byRecord: bob.record,
      }),
    ).toBe(true);
  });
});
