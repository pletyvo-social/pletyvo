import { type AccountRecord, hybridSign, hybridVerify } from './account.js';
import { hkdf, KEY_BYTES, NONCE_BYTES, open, seal, TAG_BYTES } from './aead.js';
import {
  type Bytes,
  concat,
  encodeFields,
  u32be,
  utf8,
  uuidBytes,
} from './bytes.js';
import type { KeyHolder } from './chat-key.js';
import { SIGNATURE_BYTES } from './constants.js';
import { E2eeError } from './errors.js';
import { decodePayload, encodePayload, type MessagePayload } from './message.js';
import {
  decodeReaction,
  encodeReaction,
  REACTION_CIPHERTEXT_BYTES,
  type ReactionPayload,
} from './reaction.js';

/*
 * Messages and reactions of a group. In a 1:1 chat whoever holds the key
 * and is not me is the other person. In a group every member holds it, so
 * the author signs, inside the encryption: the server sees no signature,
 * and a member who works with the server can write as nobody else.
 */

const MESSAGE = utf8('pletyvo/e2ee/v1/group-message');
const REACTION = utf8('pletyvo/e2ee/v1/group-reaction');

/** What signing and sealing add to a padded payload. */
export const GROUP_SIGNED_OVERHEAD_BYTES =
  SIGNATURE_BYTES + NONCE_BYTES + TAG_BYTES;
/** A group reaction's ciphertext is always this long. */
export const GROUP_REACTION_CIPHERTEXT_BYTES =
  REACTION_CIPHERTEXT_BYTES + SIGNATURE_BYTES;

/** Where a message or reaction sits: its group and its chat key. */
interface GroupContext {
  groupId: string;
  chatKey: Uint8Array;
  /** The chat key's id. */
  keyId: string;
}

/** Who wrote, by the keys they wrote with. */
type Author = Pick<AccountRecord, 'actor' | 'keyVersion'>;

function ownKey(chatKey: Uint8Array, salt: Uint8Array, label: Uint8Array) {
  if (chatKey.length !== KEY_BYTES)
    throw new E2eeError('invalid_input', 'expected a 32-byte chat key');
  return hkdf(chatKey, salt, label);
}

// What the ciphertext is bound to and the signature covers: its kind,
// group, key, place and author.
function place(
  label: Uint8Array,
  context: GroupContext,
  author: Author,
  where: Uint8Array[],
): Bytes {
  return encodeFields(
    label,
    uuidBytes(context.groupId),
    uuidBytes(context.keyId),
    utf8(author.actor),
    u32be(author.keyVersion),
    ...where,
  );
}

function signAndSeal(
  key: Uint8Array,
  author: KeyHolder,
  bound: Uint8Array,
  padded: Uint8Array,
): Promise<Bytes> {
  const signature = hybridSign(author.keys, encodeFields(bound, padded));
  return seal(key, concat(padded, signature), bound);
}

async function openSigned(
  key: Uint8Array,
  author: AccountRecord,
  bound: Uint8Array,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  const signed = await open(key, ciphertext, bound);
  const end = signed.length - SIGNATURE_BYTES;
  if (
    end <= 0 ||
    !hybridVerify(
      author.signingKey,
      encodeFields(bound, signed.subarray(0, end)),
      signed.subarray(end),
    )
  )
    throw new E2eeError('decrypt_failed');
  return signed.subarray(0, end);
}

interface GroupMessageContext extends GroupContext {
  /** The UUID the sending device gave the message. */
  clientId: string;
}

/**
 * A group message's ciphertext: the padded payload and its author's
 * signature, under AES-256-GCM with the message's own key. Text and
 * stickers only; throws `message_too_long` as `encryptMessage` does.
 */
export async function encryptGroupMessage(
  input: GroupMessageContext & { sender: KeyHolder; payload: MessagePayload },
): Promise<Bytes> {
  const { sender, payload } = input;
  if (payload.type === 'retention')
    throw new E2eeError('invalid_input', 'expected a text or sticker payload');
  const where = uuidBytes(input.clientId);
  return signAndSeal(
    ownKey(input.chatKey, where, MESSAGE),
    sender,
    place(MESSAGE, input, sender, [where]),
    encodePayload(payload),
  );
}

/**
 * What a group message says. `senderRecord` is the record of the version
 * its key names for the sender, already accepted by the caller. Throws
 * `decrypt_failed` when they did not write it here, and as `decodePayload`
 * does.
 */
export async function decryptGroupMessage(
  input: GroupMessageContext & {
    senderRecord: AccountRecord;
    ciphertext: Uint8Array;
  },
): Promise<MessagePayload> {
  const where = uuidBytes(input.clientId);
  const payload = decodePayload(
    await openSigned(
      ownKey(input.chatKey, where, MESSAGE),
      input.senderRecord,
      place(MESSAGE, input, input.senderRecord, [where]),
      input.ciphertext,
    ),
  );
  if (payload.type === 'retention') throw new E2eeError('unsupported_type');
  return payload;
}

interface GroupReactionContext extends GroupContext {
  /** The actor URI of who sent the message reacted to, and its client id. */
  messageSender: string;
  messageClientId: string;
}

function reactionPlace(input: GroupReactionContext, reactor: Author) {
  const message = [utf8(input.messageSender), uuidBytes(input.messageClientId)];
  return {
    // Each person's reaction on each message has a key of its own.
    key: ownKey(
      input.chatKey,
      encodeFields(...message, utf8(reactor.actor)),
      REACTION,
    ),
    bound: place(REACTION, input, reactor, message),
  };
}

/** One emoji, signed by who gives it; always `GROUP_REACTION_CIPHERTEXT_BYTES` long. */
export async function encryptGroupReaction(
  input: GroupReactionContext & {
    reactor: KeyHolder;
    emoji: string;
    sentAt: string;
  },
): Promise<Bytes> {
  const { key, bound } = reactionPlace(input, input.reactor);
  return signAndSeal(key, input.reactor, bound, encodeReaction(input));
}

/** What a group reaction says; throws `decrypt_failed` unless its reactor gave it here. */
export async function decryptGroupReaction(
  input: GroupReactionContext & {
    reactorRecord: AccountRecord;
    ciphertext: Uint8Array;
  },
): Promise<ReactionPayload> {
  const { key, bound } = reactionPlace(input, input.reactorRecord);
  return decodeReaction(
    await openSigned(key, input.reactorRecord, bound, input.ciphertext),
  );
}
