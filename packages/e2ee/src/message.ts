import { bytesField } from './account.js';
import { hkdf, open, seal } from './aead.js';
import {
  type Bytes,
  concat,
  encodeFields,
  u32be,
  utf8,
  uuidBytes,
} from './bytes.js';
import { E2EE_VERSION, PADDING_BUCKETS } from './constants.js';
import { E2eeError } from './errors.js';

const LABEL = utf8('pletyvo/e2ee/v1/message');
const LENGTH_BYTES = 4;
const FILE_KEY_BYTES = 32;
const LARGEST_BUCKET = PADDING_BUCKETS[PADDING_BUCKETS.length - 1];

/** A file of a message, as the message's readable payload names it. */
export interface AttachmentRef {
  /** The attachment's id on the sender's server. */
  id: string;
  /** The file's own key: 32 bytes as base64url. */
  key: string;
  name: string;
  /** Its media type. */
  type: string;
  /** Its size before encryption, in bytes. */
  size: number;
}

/** What a text message says, readable only on the two people's devices. */
export interface TextPayload {
  v: 1;
  type: 'text';
  text: string;
  /** When it was sent, by the sender's clock (ISO). */
  sentAt: string;
  attachments: AttachmentRef[];
}

/**
 * A change of how long the chat keeps messages, as one of the two people
 * made it: `value` is `0` (kept), `<n>m` minutes or `<n>d` days, as the
 * server is told beside it. Devices show it as a line in the chat.
 */
export interface RetentionPayload {
  v: 1;
  type: 'retention';
  value: string;
  /** When it was sent, by the sender's clock (ISO). */
  sentAt: string;
}

/** What a message can say. */
export interface StickerPayload {
  v: 1;
  type: 'sticker';
  sticker: { id: string; caption: string };
  sentAt: string;
}
export type MessagePayload = TextPayload | RetentionPayload | StickerPayload;
function isStickerPayload(value: Record<string, unknown>): boolean {
  const s = value.sticker as Partial<StickerPayload['sticker']> | null;
  return (
    value.v === E2EE_VERSION &&
    value.type === 'sticker' &&
    typeof value.sentAt === 'string' &&
    typeof s?.id === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
      s.id,
    ) &&
    typeof s.caption === 'string' &&
    s.caption.length <= 100
  );
}

/** Where a message sits: its chat key, and what its ciphertext is bound to. */
export interface MessageContext {
  chatKey: Uint8Array;
  /** The chat key's id. */
  keyId: string;
  /** The UUID the sending device gave the message. */
  clientId: string;
  /** The sender's actor URI. */
  sender: string;
}

// Each message has a key of its own, from the chat key and its client id.
function messageKey(context: MessageContext): Uint8Array {
  if (context.chatKey.length !== 32)
    throw new E2eeError('invalid_input', 'expected a 32-byte chat key');
  return hkdf(context.chatKey, uuidBytes(context.clientId), LABEL);
}

// A ciphertext opens only as this message, of this key, from this sender:
// a server cannot move it elsewhere.
function boundTo(context: MessageContext): Uint8Array {
  return encodeFields(
    LABEL,
    uuidBytes(context.keyId),
    uuidBytes(context.clientId),
    utf8(context.sender),
  );
}

function isAttachment(value: unknown): value is AttachmentRef {
  if (typeof value !== 'object' || value === null) return false;
  const ref = value as Record<string, unknown>;
  return (
    typeof ref.id === 'string' &&
    bytesField(ref.key, FILE_KEY_BYTES) !== null &&
    typeof ref.name === 'string' &&
    typeof ref.type === 'string' &&
    typeof ref.size === 'number' &&
    Number.isSafeInteger(ref.size) &&
    ref.size >= 0
  );
}

function isTextPayload(value: Record<string, unknown>): boolean {
  return (
    value.v === E2EE_VERSION &&
    value.type === 'text' &&
    typeof value.text === 'string' &&
    typeof value.sentAt === 'string' &&
    Array.isArray(value.attachments) &&
    value.attachments.every(isAttachment)
  );
}

// The value's range is the app's to check: here only its form.
const RETENTION_VALUE = /^(0|[1-9]\d*[md])$/;

function isRetentionPayload(value: Record<string, unknown>): boolean {
  return (
    value.v === E2EE_VERSION &&
    value.type === 'retention' &&
    typeof value.value === 'string' &&
    RETENTION_VALUE.test(value.value) &&
    typeof value.sentAt === 'string'
  );
}

/** The JSON this code writes for `payload`: its own fields only, in order. */
function payloadJson(payload: MessagePayload): string {
  if (payload.type === 'sticker')
    return JSON.stringify({
      v: payload.v,
      type: payload.type,
      sentAt: payload.sentAt,
      sticker: { id: payload.sticker.id, caption: payload.sticker.caption },
    });
  if (payload.type === 'retention')
    return JSON.stringify({
      v: payload.v,
      type: payload.type,
      value: payload.value,
      sentAt: payload.sentAt,
    });
  return JSON.stringify({
    v: payload.v,
    type: payload.type,
    text: payload.text,
    sentAt: payload.sentAt,
    attachments: payload.attachments.map((ref) => ({
      id: ref.id,
      key: ref.key,
      name: ref.name,
      type: ref.type,
      size: ref.size,
    })),
  });
}

// The payload's JSON behind its length, with zeros up to the next bucket.
function pad(json: Uint8Array): Uint8Array {
  const bucket = PADDING_BUCKETS.find(
    (size) => size >= LENGTH_BYTES + json.length,
  );
  if (bucket === undefined) throw new E2eeError('message_too_long');
  const padded = new Uint8Array(bucket);
  padded.set(concat(u32be(json.length), json));
  return padded;
}

function unpad(padded: Uint8Array): Uint8Array {
  const failed = () => new E2eeError('decrypt_failed');
  if (!(PADDING_BUCKETS as readonly number[]).includes(padded.length))
    throw failed();
  const length = new DataView(
    padded.buffer,
    padded.byteOffset,
    padded.byteLength,
  ).getUint32(0);
  if (length > padded.length - LENGTH_BYTES) throw failed();
  const end = LENGTH_BYTES + length;
  if (padded.subarray(end).some((byte) => byte !== 0)) throw failed();
  return padded.subarray(LENGTH_BYTES, end);
}

/**
 * The payload as JSON, padded to a size bucket so its length says little:
 * what gets sealed. Throws `message_too_long` when it does not fit the
 * largest bucket.
 */
export function encodePayload(payload: MessagePayload): Uint8Array {
  const fields = payload as unknown as Record<string, unknown>;
  if (
    !isStickerPayload(fields) &&
    !isTextPayload(fields) &&
    !isRetentionPayload(fields)
  )
    throw new E2eeError(
      'invalid_input',
      'expected a text, sticker or retention payload',
    );
  const json = utf8(payloadJson(payload));
  if (json.length > LARGEST_BUCKET - LENGTH_BYTES)
    throw new E2eeError('message_too_long');
  return pad(json);
}

/**
 * A message's ciphertext: the padded payload under AES-256-GCM with the
 * message's own key. Throws as `encodePayload` does.
 */
export async function encryptMessage(
  input: MessageContext & { payload: MessagePayload },
): Promise<Bytes> {
  const padded = encodePayload(input.payload);
  return seal(messageKey(input), padded, boundTo(input));
}

/**
 * What a message says. Throws `decrypt_failed` when the ciphertext is not
 * this message's (another key, sender, client id, or a changed byte),
 * `unsupported_version` and `unsupported_type` when a newer app wrote it.
 * A message that decrypts and names the other person as its sender was
 * written by them: only the two members hold the chat key.
 */
export async function decryptMessage(
  input: MessageContext & { ciphertext: Uint8Array },
): Promise<MessagePayload> {
  const padded = await open(
    messageKey(input),
    input.ciphertext,
    boundTo(input),
  );
  return decodePayload(padded);
}

/**
 * What `encodePayload` made. Throws `decrypt_failed` for anything else,
 * `unsupported_version` and `unsupported_type` for what a newer app wrote.
 */
export function decodePayload(padded: Uint8Array): MessagePayload {
  const failed = () => new E2eeError('decrypt_failed');
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(unpad(padded)),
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
    typeof payload.type === 'string' &&
    payload.type !== 'text' &&
    payload.type !== 'sticker' &&
    payload.type !== 'retention'
  )
    throw new E2eeError('unsupported_type');
  if (
    !isStickerPayload(payload) &&
    !isTextPayload(payload) &&
    !isRetentionPayload(payload)
  )
    throw failed();
  const decoded = payload as unknown as MessagePayload;
  // A different client may include extra fields. In particular, never pass
  // an image URL supplied by a message on to a renderer.
  if (decoded.type === 'sticker') {
    const { id, caption } = decoded.sticker;
    return {
      v: decoded.v,
      type: 'sticker',
      sticker: { id, caption },
      sentAt: decoded.sentAt,
    };
  }
  return decoded;
}
