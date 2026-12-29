import { sha256 } from '@noble/hashes/sha2.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import {
  type AccountRecord,
  bytesField,
  hybridSign,
  hybridVerify,
} from './account.js';
import { hkdf, KEY_BYTES, NONCE_BYTES, open, seal, TAG_BYTES } from './aead.js';
import {
  type Bytes,
  concat,
  encodeFields,
  equalBytes,
  toBase64Url,
  u32be,
  u64be,
  utf8,
  uuidBytes,
} from './bytes.js';
import type { KeyHolder } from './chat-key.js';
import {
  E2EE_VERSION,
  KEM_CIPHERTEXT_BYTES,
  SIGNATURE_BYTES,
} from './constants.js';
import { E2eeError } from './errors.js';
import type { GroupKeyEnvelope } from './group-key.js';

/*
 * What a group's people sign about the group itself: its name and picture
 * and who is invited (the owner), and who goes (whoever goes, or the
 * owner). A server passes these on and can make none.
 */

const PROFILE = utf8('pletyvo/e2ee/v1/group-profile');
const PROFILE_SEAL = utf8('pletyvo/e2ee/v1/group-profile-seal');
const INVITE_PROFILE = utf8('pletyvo/e2ee/v1/group-invite-profile');
const INVITE = utf8('pletyvo/e2ee/v1/group-invite');
const DEPARTURE = utf8('pletyvo/e2ee/v1/group-departure');
const NO_SALT = new Uint8Array(0);
const LENGTH_BYTES = 4;
const HASH_BYTES = 32;

const MAX_NAME = 80;
const MAX_AVATAR = 65536;
const AVATAR = /^data:image\/(webp|png|jpeg);base64,[a-zA-Z0-9+/]+={0,2}$/;

const invalid = () => new E2eeError('group_invalid');

const isCount = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= 0xffffffff;

// ---------------------------------------------------------------- profile

export interface GroupProfile {
  name: string;
  /** A small picture as a `data:` URL of a webp, png or jpeg, never a link. */
  avatar: string | null;
}

/** A name and picture as the owner signed them, to seal under any key. */
export interface SignedGroupProfile {
  ownerKeyVersion: number;
  /** `{ v, number, name, avatar }` as JSON. */
  body: Uint8Array;
  signature: Uint8Array;
}

export interface OpenedGroupProfile {
  signed: SignedGroupProfile;
  /** One more with every change: the greater is the newer. */
  number: number;
  profile: GroupProfile;
}

/** The owner's record of a key version, if this device accepted it. */
type RecordOf = (keyVersion: number) => AccountRecord | undefined;

function isProfile(value: GroupProfile): boolean {
  return (
    typeof value.name === 'string' &&
    value.name.trim() !== '' &&
    value.name.length <= MAX_NAME &&
    (value.avatar === null ||
      (typeof value.avatar === 'string' &&
        value.avatar.length <= MAX_AVATAR &&
        AVATAR.test(value.avatar)))
  );
}

const profileBytes = (
  groupId: string,
  owner: string,
  keyVersion: number,
  body: Uint8Array,
) =>
  encodeFields(PROFILE, uuidBytes(groupId), utf8(owner), u32be(keyVersion), body);

export function signGroupProfile(input: {
  groupId: string;
  owner: KeyHolder;
  number: number;
  profile: GroupProfile;
}): SignedGroupProfile {
  const { groupId, owner, number, profile } = input;
  if (!isProfile(profile) || !isCount(number))
    throw new E2eeError('invalid_input', 'expected a name and a small picture');
  const body = utf8(
    JSON.stringify({
      v: E2EE_VERSION,
      number,
      name: profile.name,
      avatar: profile.avatar,
    }),
  );
  return {
    ownerKeyVersion: owner.keyVersion,
    body,
    signature: hybridSign(
      owner.keys,
      profileBytes(groupId, owner.actor, owner.keyVersion, body),
    ),
  };
}

// A picture is far larger than a text: powers of two, then steps of 16 KiB.
const PROFILE_BUCKETS = [4096, 8192, 16384, 32768, 49152, 65536, 81920];
/** The sizes a sealed profile has, and as an invited person gets it. */
export const GROUP_PROFILE_BYTES: readonly number[] = PROFILE_BUCKETS.map(
  (size) => size + NONCE_BYTES + TAG_BYTES,
);
export const GROUP_INVITE_PROFILE_BYTES: readonly number[] =
  GROUP_PROFILE_BYTES.map((size) => size + KEM_CIPHERTEXT_BYTES);

function pad(signed: SignedGroupProfile): Uint8Array {
  const content = concat(
    u32be(signed.ownerKeyVersion),
    signed.signature,
    signed.body,
  );
  const bucket = PROFILE_BUCKETS.find(
    (size) => size >= LENGTH_BYTES + content.length,
  );
  if (bucket === undefined) throw new E2eeError('message_too_long');
  const padded = new Uint8Array(bucket);
  padded.set(concat(u32be(content.length), content));
  return padded;
}

function openProfile(
  padded: Uint8Array,
  input: { groupId: string; owner: string; recordOf: RecordOf },
): OpenedGroupProfile {
  const numbers = new DataView(
    padded.buffer,
    padded.byteOffset,
    padded.byteLength,
  );
  const bodyAt = LENGTH_BYTES + 4 + SIGNATURE_BYTES;
  if (padded.length < bodyAt) throw invalid();
  const end = LENGTH_BYTES + numbers.getUint32(0);
  if (end <= bodyAt || end > padded.length) throw invalid();
  const signed = {
    ownerKeyVersion: numbers.getUint32(LENGTH_BYTES),
    signature: padded.slice(LENGTH_BYTES + 4, bodyAt),
    body: padded.slice(bodyAt, end),
  };
  const record = input.recordOf(signed.ownerKeyVersion);
  if (
    !record ||
    record.actor !== input.owner ||
    record.keyVersion !== signed.ownerKeyVersion ||
    !hybridVerify(
      record.signingKey,
      profileBytes(
        input.groupId,
        input.owner,
        signed.ownerKeyVersion,
        signed.body,
      ),
      signed.signature,
    )
  )
    throw invalid();
  let fields: Record<string, unknown>;
  try {
    fields = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(signed.body),
    ) as Record<string, unknown>;
  } catch {
    throw invalid();
  }
  if (typeof fields?.v === 'number' && fields.v !== E2EE_VERSION)
    throw new E2eeError('unsupported_version');
  const profile = {
    name: fields.name as string,
    avatar: fields.avatar as string | null,
  };
  if (!isCount(fields.number) || !isProfile(profile)) throw invalid();
  return { signed, number: fields.number, profile };
}

interface ProfileContext {
  groupId: string;
  chatKey: Uint8Array;
  /** The chat key's id. */
  keyId: string;
}

function profileSeal(input: ProfileContext) {
  if (input.chatKey.length !== KEY_BYTES)
    throw new E2eeError('invalid_input', 'expected a 32-byte chat key');
  const group = uuidBytes(input.groupId);
  return {
    key: hkdf(input.chatKey, group, PROFILE_SEAL),
    bound: encodeFields(PROFILE_SEAL, group, uuidBytes(input.keyId)),
  };
}

/**
 * What the owner signed, under one of the group's chat keys. Any member
 * can carry it over to a new key: the signature stays the owner's.
 */
export async function sealGroupProfile(
  input: ProfileContext & { signed: SignedGroupProfile },
): Promise<Bytes> {
  const { key, bound } = profileSeal(input);
  return seal(key, pad(input.signed), bound);
}

/**
 * The group's name and picture. Throws `decrypt_failed` for another key
 * or group, `group_invalid` when the owner did not sign it.
 */
export async function openGroupProfile(
  input: ProfileContext & {
    owner: string;
    recordOf: RecordOf;
    ciphertext: Uint8Array;
  },
): Promise<OpenedGroupProfile> {
  const { key, bound } = profileSeal(input);
  return openProfile(await open(key, input.ciphertext, bound), input);
}

const inviteInfo = (groupId: string, member: string, keyVersion: number) =>
  encodeFields(
    INVITE_PROFILE,
    uuidBytes(groupId),
    utf8(member),
    u32be(keyVersion),
  );

/** The name and picture for an invited person, who has no chat key yet. */
export async function sealInviteProfile(input: {
  groupId: string;
  member: AccountRecord;
  signed: SignedGroupProfile;
}): Promise<Bytes> {
  const { member } = input;
  const { sharedSecret, cipherText } = ml_kem768_x25519.encapsulate(
    member.encryptionKey,
  );
  const info = inviteInfo(input.groupId, member.actor, member.keyVersion);
  return concat(
    cipherText,
    await seal(hkdf(sharedSecret, NO_SALT, info), pad(input.signed), info),
  );
}

/** What `sealInviteProfile` made, for the person it is for; throws as `openGroupProfile`. */
export async function openInviteProfile(input: {
  groupId: string;
  self: KeyHolder;
  owner: string;
  recordOf: RecordOf;
  sealed: Uint8Array;
}): Promise<OpenedGroupProfile> {
  const { self, sealed } = input;
  let sharedSecret: Uint8Array;
  try {
    sharedSecret = ml_kem768_x25519.decapsulate(
      sealed.subarray(0, KEM_CIPHERTEXT_BYTES),
      self.keys.encryption.secretKey,
    );
  } catch {
    throw new E2eeError('decrypt_failed');
  }
  const info = inviteInfo(input.groupId, self.actor, self.keyVersion);
  return openProfile(
    await open(
      hkdf(sharedSecret, NO_SALT, info),
      sealed.subarray(KEM_CIPHERTEXT_BYTES),
      info,
    ),
    input,
  );
}

// ------------------------------------------------- invitations, departures

/** The owner's word that a person, with exactly these keys, may join. */
export interface GroupInvite {
  v: 1;
  groupId: string;
  owner: string;
  ownerKeyVersion: number;
  member: string;
  memberKeyVersion: number;
  /** SHA-256 of the person's signing and encryption keys. */
  memberKeys: Uint8Array;
  /** The number of the member list when it was made (`inviteSpent`). */
  roster: number;
  signature: Uint8Array;
}

/** The word of who goes, or of the owner, that a member is out. */
export interface GroupDeparture {
  v: 1;
  groupId: string;
  by: string;
  byKeyVersion: number;
  member: string;
  memberKeyVersion: number;
  /** By the signer's clock (ISO, with milliseconds). */
  createdAt: string;
  signature: Uint8Array;
}

type AsJson<T> = {
  [K in keyof T]: T[K] extends Uint8Array ? string : T[K];
};
export type GroupInviteJson = AsJson<GroupInvite>;
export type GroupDepartureJson = AsJson<GroupDeparture>;

const keysHash = (record: AccountRecord): Uint8Array =>
  sha256(encodeFields(record.signingKey, record.encryptionKey));

const inviteBytes = (invite: Omit<GroupInvite, 'signature'>) =>
  encodeFields(
    INVITE,
    uuidBytes(invite.groupId),
    utf8(invite.owner),
    u32be(invite.ownerKeyVersion),
    utf8(invite.member),
    u32be(invite.memberKeyVersion),
    invite.memberKeys,
    u32be(invite.roster),
  );

export function signGroupInvite(input: {
  groupId: string;
  owner: KeyHolder;
  member: AccountRecord;
  roster: number;
}): GroupInvite {
  const { owner, member } = input;
  const unsigned = {
    v: E2EE_VERSION,
    groupId: input.groupId.toLowerCase(),
    owner: owner.actor,
    ownerKeyVersion: owner.keyVersion,
    member: member.actor,
    memberKeyVersion: member.keyVersion,
    memberKeys: keysHash(member),
    roster: input.roster,
  } as const;
  return {
    ...unsigned,
    signature: hybridSign(owner.keys, inviteBytes(unsigned)),
  };
}

/** Whether a signature over `bytes()` verifies; false for fields that can't be encoded. */
function signedBy(
  record: AccountRecord,
  bytes: () => Uint8Array,
  signature: Uint8Array,
): boolean {
  try {
    return hybridVerify(record.signingKey, bytes(), signature);
  } catch {
    return false;
  }
}

/** Whether the owner invited this very person, with these very keys, to this group. */
export function verifyGroupInvite(
  invite: GroupInvite,
  input: {
    groupId: string;
    ownerRecord: AccountRecord;
    memberRecord: AccountRecord;
  },
): boolean {
  const { ownerRecord, memberRecord } = input;
  return (
    invite.v === E2EE_VERSION &&
    invite.groupId === input.groupId.toLowerCase() &&
    invite.owner === ownerRecord.actor &&
    invite.ownerKeyVersion === ownerRecord.keyVersion &&
    invite.member === memberRecord.actor &&
    invite.memberKeyVersion === memberRecord.keyVersion &&
    equalBytes(invite.memberKeys, keysHash(memberRecord)) &&
    signedBy(ownerRecord, () => inviteBytes(invite), invite.signature)
  );
}

/**
 * Whether the person already joined with this invitation and went since:
 * one key made for a later list has them, and one for a list after that
 * does not. A server must not bring them back with it: the owner invites
 * again. Pass envelopes that `openGroupKey` accepted; one that this device
 * never saw can't tell.
 */
export function inviteSpent(
  invite: Pick<GroupInvite, 'member' | 'roster'>,
  envelopes: readonly Pick<GroupKeyEnvelope, 'roster' | 'members'>[],
): boolean {
  const has = (envelope: Pick<GroupKeyEnvelope, 'members'>) =>
    envelope.members.some(({ member }) => member === invite.member);
  const joined = envelopes
    .filter((envelope) => envelope.roster >= invite.roster && has(envelope))
    .map((envelope) => envelope.roster);
  if (joined.length === 0) return false;
  const first = Math.min(...joined);
  return envelopes.some(
    (envelope) => envelope.roster > first && !has(envelope),
  );
}

const departureBytes = (departure: Omit<GroupDeparture, 'signature'>) =>
  encodeFields(
    DEPARTURE,
    uuidBytes(departure.groupId),
    utf8(departure.by),
    u32be(departure.byKeyVersion),
    utf8(departure.member),
    u32be(departure.memberKeyVersion),
    u64be(Date.parse(departure.createdAt)),
  );

export function signGroupDeparture(input: {
  groupId: string;
  by: KeyHolder;
  member: string;
  memberKeyVersion: number;
  createdAt?: Date;
}): GroupDeparture {
  const { by } = input;
  const unsigned = {
    v: E2EE_VERSION,
    groupId: input.groupId.toLowerCase(),
    by: by.actor,
    byKeyVersion: by.keyVersion,
    member: input.member,
    memberKeyVersion: input.memberKeyVersion,
    createdAt: (input.createdAt ?? new Date()).toISOString(),
  } as const;
  return {
    ...unsigned,
    signature: hybridSign(by.keys, departureBytes(unsigned)),
  };
}

/** Whether `byRecord`'s person signed it for this group. Whether they may is the caller's to check. */
export function verifyGroupDeparture(
  departure: GroupDeparture,
  input: { groupId: string; byRecord: AccountRecord },
): boolean {
  const { byRecord } = input;
  return (
    departure.v === E2EE_VERSION &&
    departure.groupId === input.groupId.toLowerCase() &&
    departure.by === byRecord.actor &&
    departure.byKeyVersion === byRecord.keyVersion &&
    signedBy(byRecord, () => departureBytes(departure), departure.signature)
  );
}

export function groupInviteToJson(invite: GroupInvite): GroupInviteJson {
  return {
    ...invite,
    memberKeys: toBase64Url(invite.memberKeys),
    signature: toBase64Url(invite.signature),
  };
}

export function groupDepartureToJson(
  departure: GroupDeparture,
): GroupDepartureJson {
  return { ...departure, signature: toBase64Url(departure.signature) };
}

function objectOf(json: unknown): Record<string, unknown> {
  if (typeof json !== 'object' || json === null) throw invalid();
  const fields = json as Record<string, unknown>;
  if (typeof fields.v === 'number' && fields.v !== E2EE_VERSION)
    throw new E2eeError('unsupported_version');
  if (fields.v !== E2EE_VERSION) throw invalid();
  return fields;
}

const textOf = (value: unknown): string => {
  if (typeof value !== 'string' || value === '') throw invalid();
  return value;
};
const countOf = (value: unknown): number => {
  if (!isCount(value)) throw invalid();
  return value;
};
const bytesOf = (value: unknown, length: number): Bytes => {
  const bytes = bytesField(value, length);
  if (!bytes) throw invalid();
  return bytes;
};

/** An invitation a server answered: its shape only, not its signature. */
export function groupInviteFromJson(json: unknown): GroupInvite {
  const fields = objectOf(json);
  return {
    v: E2EE_VERSION,
    groupId: textOf(fields.groupId),
    owner: textOf(fields.owner),
    ownerKeyVersion: countOf(fields.ownerKeyVersion),
    member: textOf(fields.member),
    memberKeyVersion: countOf(fields.memberKeyVersion),
    memberKeys: bytesOf(fields.memberKeys, HASH_BYTES),
    roster: countOf(fields.roster),
    signature: bytesOf(fields.signature, SIGNATURE_BYTES),
  };
}

/** A departure a server answered: its shape only, not its signature. */
export function groupDepartureFromJson(json: unknown): GroupDeparture {
  const fields = objectOf(json);
  return {
    v: E2EE_VERSION,
    groupId: textOf(fields.groupId),
    by: textOf(fields.by),
    byKeyVersion: countOf(fields.byKeyVersion),
    member: textOf(fields.member),
    memberKeyVersion: countOf(fields.memberKeyVersion),
    createdAt: textOf(fields.createdAt),
    signature: bytesOf(fields.signature, SIGNATURE_BYTES),
  };
}
