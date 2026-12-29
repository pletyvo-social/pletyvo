import { sha256 } from '@noble/hashes/sha2.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import {
  type AccountRecord,
  bytesField,
  hybridSign,
  hybridVerify,
  verifyAccountRecord,
} from './account.js';
import { hkdf, KEY_BYTES, open, seal } from './aead.js';
import {
  type Bytes,
  encodeFields,
  equalBytes,
  randomBytes,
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
  MAX_GROUP_MEMBERS,
  SIGNATURE_BYTES,
  WRAPPED_KEY_BYTES,
} from './constants.js';
import { E2eeError } from './errors.js';

/*
 * The chat key of a group: the 1:1 mechanism (chat-key.ts) for up to 100
 * people. What differs: the envelope names its group and the number of
 * the member list it was made for, and it holds a hash of each wrap in
 * place of the wrap, so a device downloads only its own.
 */

const NO_SALT = new Uint8Array(0);
const HASH_BYTES = 32;
const LABEL = utf8('pletyvo/e2ee/v1/group-key');
const WRAP_LABEL = utf8('pletyvo/e2ee/v1/group-key-wrap');

/** The group's chat key sealed for one member. */
export interface GroupKeyWrap {
  /** The ML-KEM-768 + X25519 encapsulation to the member's encryption key. */
  kem: Uint8Array;
  /** The chat key under AES-256-GCM, keyed from the shared secret. */
  wrapped: Uint8Array;
}

/** A member a group key is for, with the SHA-256 of their wrap. */
export interface GroupKeyMember {
  member: string;
  keyVersion: number;
  wrap: Uint8Array;
}

/** Whose key it is and who made it, signed by the member who did. */
export interface GroupKeyEnvelope {
  v: 1;
  groupId: string;
  /** A UUID made on the creator's device; messages name their key by it. */
  keyId: string;
  creator: string;
  creatorKeyVersion: number;
  /** When it was made, by the creator's clock (ISO, with milliseconds). */
  createdAt: string;
  /** The number of the member list it was made for: one more with every change. */
  roster: number;
  /** Ordered by `member`. */
  members: GroupKeyMember[];
  signature: Uint8Array;
}

export interface GroupKeyWrapJson {
  kem: string;
  wrapped: string;
}

/** An envelope as JSON: its bytes as base64url. */
export interface GroupKeyEnvelopeJson {
  v: 1;
  groupId: string;
  keyId: string;
  creator: string;
  creatorKeyVersion: number;
  createdAt: string;
  roster: number;
  members: { member: string; keyVersion: number; wrap: string }[];
  signature: string;
}

type Unsigned = Omit<GroupKeyEnvelope, 'signature'>;
type Head = Pick<
  Unsigned,
  'groupId' | 'keyId' | 'creator' | 'creatorKeyVersion'
>;

// What a wrap is bound to: moved to another key, group or member it does not open.
function wrapInfo(head: Head, member: string, keyVersion: number): Uint8Array {
  return encodeFields(
    WRAP_LABEL,
    uuidBytes(head.groupId),
    uuidBytes(head.keyId),
    utf8(head.creator),
    u32be(head.creatorKeyVersion),
    utf8(member),
    u32be(keyVersion),
  );
}

const hashOf = (wrap: GroupKeyWrap): Uint8Array =>
  sha256(encodeFields(wrap.kem, wrap.wrapped));

/** The bytes an envelope's creator signs: every field, in a fixed order. */
export function groupKeyBytes(envelope: Unsigned): Bytes {
  return encodeFields(
    LABEL,
    uuidBytes(envelope.groupId),
    uuidBytes(envelope.keyId),
    utf8(envelope.creator),
    u32be(envelope.creatorKeyVersion),
    u64be(Date.parse(envelope.createdAt)),
    u32be(envelope.roster),
    ...envelope.members.flatMap(({ member, keyVersion, wrap }) => [
      utf8(member),
      u32be(keyVersion),
      wrap,
    ]),
  );
}

/** Whether the members are each named once, in order, and not too many. */
const inOrder = (members: readonly { member: string }[]): boolean =>
  members.length > 0 &&
  members.length <= MAX_GROUP_MEMBERS &&
  members.every(({ member }, i) => i === 0 || members[i - 1].member < member);

/**
 * A new chat key for a group, wrapped to every member (the creator too,
 * for their other devices) and signed by the creator. `members` are the
 * records of all of them, each already checked by the caller; `roster` is
 * the number of that list. `wraps` are in the order of the envelope's
 * members.
 */
export async function createGroupKey(input: {
  groupId: string;
  creator: KeyHolder;
  roster: number;
  members: readonly AccountRecord[];
  createdAt?: Date;
  keyId?: string;
}): Promise<{
  chatKey: Bytes;
  envelope: GroupKeyEnvelope;
  wraps: GroupKeyWrap[];
}> {
  const { creator } = input;
  const members = [...input.members].sort((a, b) =>
    a.actor < b.actor ? -1 : 1,
  );
  const own = members.find((member) => member.actor === creator.actor);
  if (
    !inOrder(members.map(({ actor }) => ({ member: actor }))) ||
    !own ||
    own.keyVersion !== creator.keyVersion ||
    !equalBytes(own.signingKey, creator.keys.signing.publicKey)
  )
    throw new E2eeError(
      'invalid_input',
      'expected up to 100 people, one of them the creator with these keys',
    );
  if (!members.every(verifyAccountRecord))
    throw new E2eeError('record_invalid');

  const head = {
    v: E2EE_VERSION,
    groupId: input.groupId.toLowerCase(),
    keyId: (input.keyId ?? globalThis.crypto.randomUUID()).toLowerCase(),
    creator: creator.actor,
    creatorKeyVersion: creator.keyVersion,
    createdAt: (input.createdAt ?? new Date()).toISOString(),
    roster: input.roster,
  } as const;
  const chatKey = randomBytes(KEY_BYTES);
  const wraps = await Promise.all(
    members.map(async (member): Promise<GroupKeyWrap> => {
      const { sharedSecret, cipherText } = ml_kem768_x25519.encapsulate(
        member.encryptionKey,
      );
      const info = wrapInfo(head, member.actor, member.keyVersion);
      return {
        kem: cipherText,
        wrapped: await seal(hkdf(sharedSecret, NO_SALT, info), chatKey, info),
      };
    }),
  );
  const unsigned: Unsigned = {
    ...head,
    members: members.map(({ actor, keyVersion }, i) => ({
      member: actor,
      keyVersion,
      wrap: hashOf(wraps[i]),
    })),
  };
  return {
    chatKey,
    wraps,
    envelope: {
      ...unsigned,
      signature: hybridSign(creator.keys, groupKeyBytes(unsigned)),
    },
  };
}

/**
 * The chat key, for one of the group's members with their `wrap`. Throws
 * `envelope_invalid` unless it is of this group, made and signed by one of
 * the members it names under `creatorRecord`, and `wrap` is the one signed
 * for this person; `wrong_key_version` when it is for keys this person no
 * longer has. Whether `creatorRecord` is really the creator's is the
 * caller's to check first (`classifyRecord`).
 */
export async function openGroupKey(
  envelope: GroupKeyEnvelope,
  wrap: GroupKeyWrap,
  input: { groupId: string; self: KeyHolder; creatorRecord: AccountRecord },
): Promise<Bytes> {
  const invalid = () => new E2eeError('envelope_invalid');
  const { self, creatorRecord } = input;
  const mine = envelope.members.find(({ member }) => member === self.actor);
  if (
    envelope.v !== E2EE_VERSION ||
    envelope.groupId !== input.groupId.toLowerCase() ||
    !inOrder(envelope.members) ||
    !mine ||
    !envelope.members.some(
      ({ member, keyVersion }) =>
        member === envelope.creator &&
        keyVersion === envelope.creatorKeyVersion,
    ) ||
    creatorRecord.actor !== envelope.creator ||
    creatorRecord.keyVersion !== envelope.creatorKeyVersion ||
    !verifyAccountRecord(creatorRecord)
  )
    throw invalid();
  let signed: Uint8Array;
  try {
    signed = groupKeyBytes(envelope);
  } catch {
    throw invalid();
  }
  if (!hybridVerify(creatorRecord.signingKey, signed, envelope.signature))
    throw invalid();
  if (mine.keyVersion !== self.keyVersion)
    throw new E2eeError('wrong_key_version');
  if (!wrap || !equalBytes(hashOf(wrap), mine.wrap)) throw invalid();
  try {
    const sharedSecret = ml_kem768_x25519.decapsulate(
      wrap.kem,
      self.keys.encryption.secretKey,
    );
    const info = wrapInfo(envelope, mine.member, mine.keyVersion);
    const chatKey = await open(
      hkdf(sharedSecret, NO_SALT, info),
      wrap.wrapped,
      info,
    );
    if (chatKey.length !== KEY_BYTES) throw invalid();
    return chatKey;
  } catch {
    throw invalid();
  }
}

/**
 * The key to send with: of those made for exactly `members` with exactly
 * these key versions, the one made last by its signed time, then by the
 * greater key id. Every device picks the same one. Null when a new key has
 * to be made. Pass only envelopes that `openGroupKey` accepted.
 */
export function pickGroupKey(
  envelopes: readonly GroupKeyEnvelope[],
  members: readonly { member: string; keyVersion: number }[],
): GroupKeyEnvelope | null {
  const current = new Map(
    members.map(({ member, keyVersion }) => [member, keyVersion]),
  );
  let picked: GroupKeyEnvelope | null = null;
  for (const envelope of envelopes) {
    if (
      envelope.members.length !== current.size ||
      !envelope.members.every(
        ({ member, keyVersion }) => current.get(member) === keyVersion,
      )
    )
      continue;
    const later = picked
      ? Date.parse(envelope.createdAt) - Date.parse(picked.createdAt)
      : 1;
    if (later > 0 || (later === 0 && envelope.keyId > picked!.keyId))
      picked = envelope;
  }
  return picked;
}

export function groupWrapToJson(wrap: GroupKeyWrap): GroupKeyWrapJson {
  return { kem: toBase64Url(wrap.kem), wrapped: toBase64Url(wrap.wrapped) };
}

/** A wrap a server answered; throws `envelope_invalid` for a wrong shape. */
export function groupWrapFromJson(json: unknown): GroupKeyWrap {
  const fields = (json ?? {}) as Record<string, unknown>;
  const kem = bytesField(fields.kem, KEM_CIPHERTEXT_BYTES);
  const wrapped = bytesField(fields.wrapped, WRAPPED_KEY_BYTES);
  if (!kem || !wrapped) throw new E2eeError('envelope_invalid');
  return { kem, wrapped };
}

export function groupKeyToJson(
  envelope: GroupKeyEnvelope,
): GroupKeyEnvelopeJson {
  return {
    ...envelope,
    members: envelope.members.map(({ member, keyVersion, wrap }) => ({
      member,
      keyVersion,
      wrap: toBase64Url(wrap),
    })),
    signature: toBase64Url(envelope.signature),
  };
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= 0xffffffff;

/**
 * An envelope a server answered. Throws `unsupported_version` for a newer
 * format, `envelope_invalid` for a wrong shape. The signature is not
 * checked here.
 */
export function groupKeyFromJson(json: unknown): GroupKeyEnvelope {
  const invalid = () => new E2eeError('envelope_invalid');
  if (typeof json !== 'object' || json === null) throw invalid();
  const fields = json as Record<string, unknown>;
  if (typeof fields.v === 'number' && fields.v !== E2EE_VERSION)
    throw new E2eeError('unsupported_version');
  const { groupId, keyId, creator, creatorKeyVersion, createdAt, roster } =
    fields;
  const signature = bytesField(fields.signature, SIGNATURE_BYTES);
  if (
    fields.v !== E2EE_VERSION ||
    typeof groupId !== 'string' ||
    typeof keyId !== 'string' ||
    typeof creator !== 'string' ||
    typeof createdAt !== 'string' ||
    Number.isNaN(Date.parse(createdAt)) ||
    !isCount(creatorKeyVersion) ||
    !isCount(roster) ||
    !Array.isArray(fields.members) ||
    !signature
  )
    throw invalid();
  const members = fields.members.map((item): GroupKeyMember => {
    const { member, keyVersion, wrap } = (item ?? {}) as Record<
      string,
      unknown
    >;
    const hash = bytesField(wrap, HASH_BYTES);
    if (typeof member !== 'string' || !isCount(keyVersion) || !hash)
      throw invalid();
    return { member, keyVersion, wrap: hash };
  });
  return {
    v: E2EE_VERSION,
    groupId,
    keyId,
    creator,
    creatorKeyVersion,
    createdAt,
    roster,
    members,
    signature,
  };
}
