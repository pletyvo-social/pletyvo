import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import {
  type AccountKeys,
  type AccountRecord,
  bytesField,
  hybridSign,
  hybridVerify,
  verifyAccountRecord,
} from './account.js';
import { hkdf, open, seal } from './aead.js';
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
import {
  E2EE_VERSION,
  KEM_CIPHERTEXT_BYTES,
  SIGNATURE_BYTES,
  WRAPPED_KEY_BYTES,
} from './constants.js';
import { E2eeError } from './errors.js';

const CHAT_KEY_BYTES = 32;
const NO_SALT = new Uint8Array(0);
const ENVELOPE_LABEL = utf8('pletyvo/e2ee/v1/chat-key');
const WRAP_LABEL = utf8('pletyvo/e2ee/v1/chat-key-wrap');

/** A chat key sealed for one member. */
export interface ChatKeyWrap {
  /** The member's actor URI. */
  member: string;
  /** The version of the member's keys it was wrapped to. */
  keyVersion: number;
  /** The ML-KEM-768 + X25519 encapsulation to the member's encryption key. */
  kem: Uint8Array;
  /** The chat key under AES-256-GCM, keyed from the shared secret. */
  wrapped: Uint8Array;
}

/**
 * A chat key as it is stored and passed on: wrapped to both members and
 * signed by the member who made it.
 */
export interface ChatKeyEnvelope {
  v: 1;
  /** A UUID made on the creator's device; messages name their key by it. */
  keyId: string;
  /** The creator's actor URI. */
  creator: string;
  creatorKeyVersion: number;
  /** When it was made, by the creator's clock (ISO, with milliseconds). */
  createdAt: string;
  /** One per member, ordered by `member`. */
  wraps: [ChatKeyWrap, ChatKeyWrap];
  signature: Uint8Array;
}

export interface ChatKeyWrapJson {
  member: string;
  keyVersion: number;
  kem: string;
  wrapped: string;
}

/** An envelope as JSON: its bytes as base64url. */
export interface ChatKeyEnvelopeJson {
  v: 1;
  keyId: string;
  creator: string;
  creatorKeyVersion: number;
  createdAt: string;
  wraps: [ChatKeyWrapJson, ChatKeyWrapJson];
  signature: string;
}

/** A person with the keys of one key version: who makes or opens a chat key. */
export interface KeyHolder {
  actor: string;
  keyVersion: number;
  keys: AccountKeys;
}

type Unsigned = Omit<ChatKeyEnvelope, 'signature'>;

// What a wrap is bound to: this key, its creator, and the member and
// version it is for. A wrap moved into another envelope does not open.
function wrapInfo(
  envelope: Pick<Unsigned, 'keyId' | 'creator' | 'creatorKeyVersion'>,
  member: string,
  keyVersion: number,
): Uint8Array {
  return encodeFields(
    WRAP_LABEL,
    uuidBytes(envelope.keyId),
    utf8(envelope.creator),
    u32be(envelope.creatorKeyVersion),
    utf8(member),
    u32be(keyVersion),
  );
}

/** The bytes an envelope's creator signs: every field, in a fixed order. */
export function envelopeBytes(envelope: Unsigned): Bytes {
  return encodeFields(
    ENVELOPE_LABEL,
    uuidBytes(envelope.keyId),
    utf8(envelope.creator),
    u32be(envelope.creatorKeyVersion),
    u64be(Date.parse(envelope.createdAt)),
    ...envelope.wraps.flatMap((wrap) => [
      utf8(wrap.member),
      u32be(wrap.keyVersion),
      wrap.kem,
      wrap.wrapped,
    ]),
  );
}

/**
 * A new chat key for two people, wrapped to both (the creator too, for
 * their other devices) and signed by the creator. `members` are the two
 * account records, the creator's own among them, each already checked by
 * the caller (`verifyAccountRecord`, `classifyRecord`).
 */
export async function createChatKey(input: {
  creator: KeyHolder;
  members: readonly [AccountRecord, AccountRecord];
  createdAt?: Date;
  keyId?: string;
}): Promise<{ chatKey: Bytes; envelope: ChatKeyEnvelope }> {
  const { creator, members } = input;
  const own = members.find((member) => member.actor === creator.actor);
  if (
    members[0].actor === members[1].actor ||
    !own ||
    own.keyVersion !== creator.keyVersion ||
    !equalBytes(own.signingKey, creator.keys.signing.publicKey)
  )
    throw new E2eeError(
      'invalid_input',
      'expected two people, one of them the creator with these keys',
    );
  if (!members.every(verifyAccountRecord))
    throw new E2eeError('record_invalid');

  const head = {
    v: E2EE_VERSION,
    keyId: (input.keyId ?? globalThis.crypto.randomUUID()).toLowerCase(),
    creator: creator.actor,
    creatorKeyVersion: creator.keyVersion,
    createdAt: (input.createdAt ?? new Date()).toISOString(),
  } as const;
  const chatKey = randomBytes(CHAT_KEY_BYTES);
  const ordered = [...members].sort((a, b) => (a.actor < b.actor ? -1 : 1));
  const wraps = await Promise.all(
    ordered.map(async (member): Promise<ChatKeyWrap> => {
      const { sharedSecret, cipherText } = ml_kem768_x25519.encapsulate(
        member.encryptionKey,
      );
      const info = wrapInfo(head, member.actor, member.keyVersion);
      return {
        member: member.actor,
        keyVersion: member.keyVersion,
        kem: cipherText,
        wrapped: await seal(hkdf(sharedSecret, NO_SALT, info), chatKey, info),
      };
    }),
  );
  const unsigned: Unsigned = { ...head, wraps: [wraps[0], wraps[1]] };
  return {
    chatKey,
    envelope: {
      ...unsigned,
      signature: hybridSign(creator.keys, envelopeBytes(unsigned)),
    },
  };
}

/**
 * The chat key in an envelope, for one of its two members. Checks, in
 * order: the members are exactly this person and `other`; the creator is
 * one of them; `creatorRecord` is the creator's record of the version the
 * envelope names and verifies; the envelope's signature verifies under it;
 * then opens this person's wrap. Throws `envelope_invalid` when any of
 * that fails, and `wrong_key_version` when the wrap is for keys this
 * person no longer has.
 *
 * Whether `creatorRecord` is really the creator's is the caller's to check
 * first (`classifyRecord`); an envelope under an untrusted record must not
 * be used.
 */
export async function openChatKey(
  envelope: ChatKeyEnvelope,
  input: { self: KeyHolder; other: string; creatorRecord: AccountRecord },
): Promise<Bytes> {
  const invalid = () => new E2eeError('envelope_invalid');
  const { self, other, creatorRecord } = input;
  const mine = envelope.wraps.find((wrap) => wrap.member === self.actor);
  const theirs = envelope.wraps.find((wrap) => wrap.member === other);
  if (
    envelope.v !== E2EE_VERSION ||
    envelope.wraps.length !== 2 ||
    self.actor === other ||
    !mine ||
    !theirs
  )
    throw invalid();
  if (envelope.creator !== self.actor && envelope.creator !== other)
    throw invalid();
  if (
    creatorRecord.actor !== envelope.creator ||
    creatorRecord.keyVersion !== envelope.creatorKeyVersion ||
    !verifyAccountRecord(creatorRecord)
  )
    throw invalid();
  let signed: Uint8Array;
  try {
    signed = envelopeBytes(envelope);
  } catch {
    throw invalid();
  }
  if (!hybridVerify(creatorRecord.signingKey, signed, envelope.signature))
    throw invalid();
  if (mine.keyVersion !== self.keyVersion)
    throw new E2eeError('wrong_key_version');
  try {
    const sharedSecret = ml_kem768_x25519.decapsulate(
      mine.kem,
      self.keys.encryption.secretKey,
    );
    const info = wrapInfo(envelope, mine.member, mine.keyVersion);
    const chatKey = await open(
      hkdf(sharedSecret, NO_SALT, info),
      mine.wrapped,
      info,
    );
    if (chatKey.length !== CHAT_KEY_BYTES) throw invalid();
    return chatKey;
  } catch {
    throw invalid();
  }
}

/**
 * The key to send with: of the envelopes wrapped to both members' current
 * key versions (`current`, by actor URI), the one made last by its signed
 * time, then by the greater key id. Every device of both people picks the
 * same one, whatever order a server lists them in. Null when a new key has
 * to be made. Pass only envelopes that `openChatKey` accepted.
 */
export function pickSendKey(
  envelopes: readonly ChatKeyEnvelope[],
  current: Readonly<Record<string, number>>,
): ChatKeyEnvelope | null {
  let picked: ChatKeyEnvelope | null = null;
  for (const envelope of envelopes) {
    if (
      !envelope.wraps.every((wrap) => current[wrap.member] === wrap.keyVersion)
    )
      continue;
    if (!picked) {
      picked = envelope;
      continue;
    }
    const made = Date.parse(envelope.createdAt);
    const pickedMade = Date.parse(picked.createdAt);
    if (
      made > pickedMade ||
      (made === pickedMade && envelope.keyId > picked.keyId)
    )
      picked = envelope;
  }
  return picked;
}

export function envelopeToJson(envelope: ChatKeyEnvelope): ChatKeyEnvelopeJson {
  const wrap = (from: ChatKeyWrap): ChatKeyWrapJson => ({
    member: from.member,
    keyVersion: from.keyVersion,
    kem: toBase64Url(from.kem),
    wrapped: toBase64Url(from.wrapped),
  });
  return {
    v: envelope.v,
    keyId: envelope.keyId,
    creator: envelope.creator,
    creatorKeyVersion: envelope.creatorKeyVersion,
    createdAt: envelope.createdAt,
    wraps: [wrap(envelope.wraps[0]), wrap(envelope.wraps[1])],
    signature: toBase64Url(envelope.signature),
  };
}

function isKeyVersion(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 0xffffffff
  );
}

function isCanonicalTime(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString() === value;
}

function wrapFromJson(json: unknown): ChatKeyWrap | null {
  if (typeof json !== 'object' || json === null) return null;
  const fields = json as Record<string, unknown>;
  const kem = bytesField(fields.kem, KEM_CIPHERTEXT_BYTES);
  const wrapped = bytesField(fields.wrapped, WRAPPED_KEY_BYTES);
  if (
    typeof fields.member !== 'string' ||
    fields.member === '' ||
    !isKeyVersion(fields.keyVersion) ||
    !kem ||
    !wrapped
  )
    return null;
  return { member: fields.member, keyVersion: fields.keyVersion, kem, wrapped };
}

/**
 * An envelope from JSON a server answered. Throws `unsupported_version`
 * for a newer format and `envelope_invalid` for a wrong shape, size or
 * order. Nothing is verified here: `openChatKey` does that.
 */
export function envelopeFromJson(json: unknown): ChatKeyEnvelope {
  const invalid = () => new E2eeError('envelope_invalid');
  if (typeof json !== 'object' || json === null) throw invalid();
  const fields = json as Record<string, unknown>;
  if (typeof fields.v === 'number' && fields.v !== E2EE_VERSION)
    throw new E2eeError('unsupported_version');
  const signature = bytesField(fields.signature, SIGNATURE_BYTES);
  const wraps = Array.isArray(fields.wraps)
    ? fields.wraps.map(wrapFromJson)
    : [];
  const [first, second] = wraps;
  if (
    fields.v !== E2EE_VERSION ||
    typeof fields.keyId !== 'string' ||
    typeof fields.creator !== 'string' ||
    fields.creator === '' ||
    !isKeyVersion(fields.creatorKeyVersion) ||
    !isCanonicalTime(fields.createdAt) ||
    wraps.length !== 2 ||
    !first ||
    !second ||
    !(first.member < second.member) ||
    !signature
  )
    throw invalid();
  try {
    uuidBytes(fields.keyId);
  } catch {
    throw invalid();
  }
  return {
    v: E2EE_VERSION,
    keyId: fields.keyId.toLowerCase(),
    creator: fields.creator,
    creatorKeyVersion: fields.creatorKeyVersion,
    createdAt: fields.createdAt,
    wraps: [first, second],
    signature,
  };
}
