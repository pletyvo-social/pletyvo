import { describe, expect, it } from 'vitest';
import { hkdf, seal } from './aead.js';
import {
  concat,
  encodeFields,
  fromBase64Url,
  u32be,
  utf8,
  uuidBytes,
} from './bytes.js';
import {
  REACTION_CIPHERTEXT_BYTES,
  decryptReaction,
  encryptReaction,
  isReactionEmoji,
} from './reaction.js';
import { codeOf, counting, unhex } from './testing.js';
import vectors from './vectors.json' with { type: 'json' };

const chatKey = counting(32, 40);
const keyId = '0193c1a0-0000-7000-8000-000000000001';
const messageClientId = '0193c1a0-1111-7000-8000-000000000001';
const messageSender = 'https://a.example/users/alice';
const reactor = 'https://b.example/users/bob';
const where = { chatKey, keyId, messageSender, messageClientId, reactor };
const sentAt = '2026-12-20T12:00:00.000Z';

/** Whatever JSON, padded and sealed as a reaction is. */
const sealedByHand = (json: unknown) => {
  const body = utf8(JSON.stringify(json));
  const padded = new Uint8Array(256);
  padded.set(concat(u32be(body.length), body));
  const label = utf8('pletyvo/e2ee/v1/reaction');
  return seal(
    hkdf(
      chatKey,
      encodeFields(
        utf8(messageSender),
        uuidBytes(messageClientId),
        utf8(reactor),
      ),
      label,
    ),
    padded,
    encodeFields(
      label,
      uuidBytes(keyId),
      utf8(messageSender),
      uuidBytes(messageClientId),
      utf8(reactor),
    ),
  );
};

describe('a reaction', () => {
  it('decrypts to what was encrypted', async () => {
    const ciphertext = await encryptReaction({ ...where, emoji: '👍', sentAt });
    expect(await decryptReaction({ ...where, ciphertext })).toEqual({
      v: 1,
      type: 'reaction',
      emoji: '👍',
      sentAt,
    });
  });

  it('is always 284 bytes, whatever the emoji', async () => {
    for (const emoji of ['👍', '👩🏽‍❤️‍💋‍👨🏿']) {
      const ciphertext = await encryptReaction({ ...where, emoji, sentAt });
      expect(ciphertext.length).toBe(REACTION_CIPHERTEXT_BYTES);
    }
    expect(REACTION_CIPHERTEXT_BYTES).toBe(284);
  });

  it('opens only for this message, reactor and key', async () => {
    const ciphertext = await encryptReaction({ ...where, emoji: '🔥', sentAt });
    const elsewhere = [
      { messageSender: 'https://c.example/users/carol' },
      { messageClientId: '0193c1a0-1111-7000-8000-000000000002' },
      { reactor: messageSender },
      { keyId: '0193c1a0-0000-7000-8000-000000000002' },
    ];
    for (const change of elsewhere)
      expect(
        await codeOf(() =>
          decryptReaction({ ...where, ...change, ciphertext }),
        ),
      ).toBe('decrypt_failed');
  });

  it('refuses to encrypt what is not one emoji', async () => {
    for (const emoji of ['a', '👍👍', '', ':blob:'])
      expect(
        await codeOf(() => encryptReaction({ ...where, emoji, sentAt })),
      ).toBe('invalid_input');
  });

  it('says so when it is of a newer version, and refuses another kind', async () => {
    const newer = await sealedByHand({
      v: 2,
      type: 'reaction',
      emoji: '👍',
      sentAt,
    });
    expect(
      await codeOf(() => decryptReaction({ ...where, ciphertext: newer })),
    ).toBe('unsupported_version');
    const text = await sealedByHand({ v: 1, type: 'text', emoji: '👍', sentAt });
    expect(
      await codeOf(() => decryptReaction({ ...where, ciphertext: text })),
    ).toBe('decrypt_failed');
    const notEmoji = await sealedByHand({
      v: 1,
      type: 'reaction',
      emoji: 'hi',
      sentAt,
    });
    expect(
      await codeOf(() => decryptReaction({ ...where, ciphertext: notEmoji })),
    ).toBe('decrypt_failed');
  });

  it('drops fields another client added', async () => {
    const ciphertext = await sealedByHand({
      v: 1,
      type: 'reaction',
      emoji: '😂',
      sentAt,
      url: 'https://invalid.example',
    });
    expect(await decryptReaction({ ...where, ciphertext })).toEqual({
      v: 1,
      type: 'reaction',
      emoji: '😂',
      sentAt,
    });
  });

  it('decrypts the fixed vector to its stored payload', async () => {
    const stored = vectors.reaction;
    expect(
      await decryptReaction({
        chatKey: unhex(stored.chatKey),
        keyId: stored.keyId,
        messageSender: stored.messageSender,
        messageClientId: stored.messageClientId,
        reactor: stored.reactor,
        ciphertext: fromBase64Url(stored.ciphertext),
      }),
    ).toEqual(stored.payload);
  });
});

describe('isReactionEmoji', () => {
  it('takes one emoji, skin tones and joined ones too', () => {
    for (const emoji of ['👍', '❤️', '🏳️‍🌈', '👩🏽‍❤️‍💋‍👨🏿', '👍🏾'])
      expect(isReactionEmoji(emoji)).toBe(true);
  });

  it('refuses text, two emoji, nothing and an unqualified heart', () => {
    for (const value of ['a', '👍👍', '', ':blob:', '❤', '👍 '])
      expect(isReactionEmoji(value)).toBe(false);
  });
});
