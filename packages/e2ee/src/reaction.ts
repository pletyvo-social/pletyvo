import { hkdf, NONCE_BYTES, open, seal, TAG_BYTES } from './aead.js';
import {
  type Bytes,
  concat,
  encodeFields,
  u32be,
  utf8,
  uuidBytes,
} from './bytes.js';
import { E2EE_VERSION } from './constants.js';
import { E2eeError } from './errors.js';

const LABEL = utf8('pletyvo/e2ee/v1/reaction');
const LENGTH_BYTES = 4;
/** Every reaction pads to this: an emoji's length says nothing. */
const PADDED_BYTES = 256;

/** A reaction's ciphertext is always this long: nonce, padded payload, tag. */
export const REACTION_CIPHERTEXT_BYTES = NONCE_BYTES + PADDED_BYTES + TAG_BYTES;

/**
 * One part of an emoji, for engines without the `v` flag (Safari before
 * 17, Firefox before 116): a flag, a keycap, an emoji with its variation
 * selector or skin tone and tag letters, or a lone skin tone. It takes
 * every RGI emoji, and also any two flag letters and any ZWJ join of
 * parts, which a device with the exact rule drops when it reads them.
 */
const ROUGH_PART =
  '(?:\\p{RI}\\p{RI}|[#*0-9]\\uFE0F\\u20E3|(?!\\p{RI})(?:\\p{Emoji_Presentation}|\\p{Extended_Pictographic}\\uFE0F|\\p{Emoji_Modifier_Base})\\p{Emoji_Modifier}?(?:[\\u{E0020}-\\u{E007E}]+\\u{E007F})?|\\p{Emoji_Modifier})';

let oneEmoji: RegExp | undefined;

/**
 * One fully-qualified Unicode emoji, skin tones and joined sequences too.
 * Built on first use: an engine without the `v` flag throws on it, and
 * the package must still load there.
 */
function oneEmojiRule(): RegExp {
  if (!oneEmoji) {
    try {
      oneEmoji = new RegExp('^\\p{RGI_Emoji}$', 'v');
    } catch {
      oneEmoji = new RegExp(`^${ROUGH_PART}(?:\\u200D${ROUGH_PART})*$`, 'u');
    }
  }
  return oneEmoji;
}

/**
 * Whether `value` is exactly one emoji a reaction may be. Text only: a
 * regular expression would read `['👍']` as the text `'👍'`.
 */
export function isReactionEmoji(value: unknown): value is string {
  return typeof value === 'string' && oneEmojiRule().test(value);
}

/** What a reaction says, readable only on the two people's devices. */
export interface ReactionPayload {
  v: 1;
  type: 'reaction';
  emoji: string;
  /** When it was given, by the reactor's clock (ISO). */
  sentAt: string;
}

/**
 * Where a reaction sits: its chat key, the message it is on (by its
 * sender and client id, which both servers and both devices share), and
 * who reacts.
 */
export interface ReactionContext {
  chatKey: Uint8Array;
  /** The chat key's id. */
  keyId: string;
  /** The actor URI of who sent the message reacted to. */
  messageSender: string;
  /** The client id of the message reacted to. */
  messageClientId: string;
  /** The actor URI of who reacts. */
  reactor: string;
}

function target(context: ReactionContext): Bytes[] {
  return [
    utf8(context.messageSender),
    uuidBytes(context.messageClientId),
    utf8(context.reactor),
  ];
}

// Each person's reaction on each message has a key of its own.
function reactionKey(context: ReactionContext): Uint8Array {
  if (context.chatKey.length !== 32)
    throw new E2eeError('invalid_input', 'expected a 32-byte chat key');
  return hkdf(context.chatKey, encodeFields(...target(context)), LABEL);
}

// A ciphertext opens only as this person's reaction on this message, under
// this key: a server cannot move it to another message or person.
function boundTo(context: ReactionContext): Uint8Array {
  return encodeFields(LABEL, uuidBytes(context.keyId), ...target(context));
}

/** An emoji as padded JSON, always the same size: what gets sealed. */
export function encodeReaction(input: {
  emoji: string;
  sentAt: string;
}): Uint8Array {
  if (!isReactionEmoji(input.emoji) || typeof input.sentAt !== 'string')
    throw new E2eeError('invalid_input', 'expected one emoji');
  const json = utf8(
    JSON.stringify({
      v: E2EE_VERSION,
      type: 'reaction',
      emoji: input.emoji,
      sentAt: input.sentAt,
    }),
  );
  if (LENGTH_BYTES + json.length > PADDED_BYTES)
    throw new E2eeError('invalid_input', 'sentAt too long');
  const padded = new Uint8Array(PADDED_BYTES);
  padded.set(concat(u32be(json.length), json));
  return padded;
}

/**
 * A reaction's ciphertext: `{ v, type, emoji, sentAt }` as JSON, padded
 * to 256 bytes, under AES-256-GCM with the reaction's own key; always
 * `REACTION_CIPHERTEXT_BYTES` long. A server holding it can delete it, or
 * hand back an older one of the same person on the same message, but can
 * neither read nor forge nor move one.
 */
export async function encryptReaction(
  input: ReactionContext & { emoji: string; sentAt: string },
): Promise<Bytes> {
  const padded = encodeReaction(input);
  return seal(reactionKey(input), padded, boundTo(input));
}

/**
 * What a reaction says. Throws `decrypt_failed` when the ciphertext is
 * not this person's reaction on this message under this key, or doesn't
 * say one emoji; `unsupported_version` when a newer app wrote it.
 */
export async function decryptReaction(
  input: ReactionContext & { ciphertext: Uint8Array },
): Promise<ReactionPayload> {
  const padded = await open(
    reactionKey(input),
    input.ciphertext,
    boundTo(input),
  );
  return decodeReaction(padded);
}

/** What `encodeReaction` made; throws as `decryptReaction` does. */
export function decodeReaction(padded: Uint8Array): ReactionPayload {
  const failed = () => new E2eeError('decrypt_failed');
  if (padded.length !== PADDED_BYTES) throw failed();
  const length = new DataView(
    padded.buffer,
    padded.byteOffset,
    padded.byteLength,
  ).getUint32(0);
  if (length > PADDED_BYTES - LENGTH_BYTES) throw failed();
  const end = LENGTH_BYTES + length;
  if (padded.subarray(end).some((byte) => byte !== 0)) throw failed();
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        padded.subarray(LENGTH_BYTES, end),
      ),
    );
  } catch {
    throw failed();
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw failed();
  const payload = parsed as Record<string, unknown>;
  if (typeof payload.v === 'number' && payload.v !== E2EE_VERSION)
    throw new E2eeError('unsupported_version');
  if (
    payload.v !== E2EE_VERSION ||
    payload.type !== 'reaction' ||
    typeof payload.emoji !== 'string' ||
    !isReactionEmoji(payload.emoji) ||
    typeof payload.sentAt !== 'string'
  )
    throw failed();
  // Another client may add fields: only these go on.
  return {
    v: E2EE_VERSION,
    type: 'reaction',
    emoji: payload.emoji,
    sentAt: payload.sentAt,
  };
}
