import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

/** One emoji each, of every kind people pick. */
const EMOJI = [
  '👍',
  '❤️',
  '👍🏾',
  '🏽',
  '🇺🇦',
  '🏴󠁧󠁢󠁳󠁣󠁴󠁿',
  '#️⃣',
  '©️',
  '🏳️‍🌈',
  '👩🏽‍❤️‍💋‍👨🏿',
  '🐦‍🔥',
];

/** Not one emoji: text, several, broken sequences, markup, control characters. */
const JUNK = [
  '',
  'a',
  'УКР',
  '1',
  '\u00a9',
  '\u2764',
  '#\u20e3',
  '👍👍',
  '👍x',
  '👍 ',
  ' 👍',
  '\n👍',
  '👍\u0000',
  '\u202e👍',
  '<b>👍</b>',
  ':blob:',
  '🇦🇦',
  '🇦',
  '👍🏽🏽',
  '👍\u200d👍',
  '\u200d',
  '\ufe0f',
  '\ud83d',
  '👍'.repeat(17),
  'a'.repeat(10_000),
];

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
    for (const emoji of JUNK)
      expect(
        await codeOf(() => encryptReaction({ ...where, emoji, sentAt })),
        JSON.stringify(emoji.slice(0, 20)),
      ).toBe('invalid_input');
    for (const emoji of [null, 1, ['👍']] as unknown as string[])
      expect(
        await codeOf(() => encryptReaction({ ...where, emoji, sentAt })),
      ).toBe('invalid_input');
  });

  it('encrypts and decrypts every kind of emoji', async () => {
    for (const emoji of EMOJI) {
      const ciphertext = await encryptReaction({ ...where, emoji, sentAt });
      expect(ciphertext.length).toBe(REACTION_CIPHERTEXT_BYTES);
      expect((await decryptReaction({ ...where, ciphertext })).emoji).toBe(
        emoji,
      );
    }
  });

  // What a changed client could seal with the right key: it must not show.
  it('refuses a reaction sealed around what is not one emoji', async () => {
    for (const emoji of [
      ...JUNK.filter((value) => value.length < 100),
      null,
      7,
      ['👍'],
      { text: '👍' },
    ]) {
      const ciphertext = await sealedByHand({
        v: 1,
        type: 'reaction',
        emoji,
        sentAt,
      });
      expect(
        await codeOf(() => decryptReaction({ ...where, ciphertext })),
        JSON.stringify(emoji),
      ).toBe('decrypt_failed');
    }
    const noEmoji = await sealedByHand({ v: 1, type: 'reaction', sentAt });
    expect(
      await codeOf(() => decryptReaction({ ...where, ciphertext: noEmoji })),
    ).toBe('decrypt_failed');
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
    const text = await sealedByHand({
      v: 1,
      type: 'text',
      emoji: '👍',
      sentAt,
    });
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
  it('takes one emoji: skin tones, flags, keycaps and joined ones too', () => {
    for (const emoji of EMOJI) expect(isReactionEmoji(emoji), emoji).toBe(true);
  });

  it('refuses text, several emoji, broken sequences and control characters', () => {
    for (const value of JUNK)
      expect(isReactionEmoji(value), JSON.stringify(value.slice(0, 20))).toBe(
        false,
      );
  });

  // A regular expression reads ['👍'] as the text '👍'.
  it('refuses what is no text, an emoji in a list too', () => {
    for (const value of [null, undefined, 1, ['👍'], { emoji: '👍' }])
      expect(isReactionEmoji(value), JSON.stringify(value)).toBe(false);
  });
});

/**
 * A RegExp as Safari before 17 and Firefox before 116 have it: no `v`
 * flag. Regular expression literals elsewhere are not touched.
 */
function withoutVFlag() {
  const Real = RegExp;
  vi.stubGlobal(
    'RegExp',
    new Proxy(Real, {
      construct: (target, args: [string, string?]) => {
        if (args[1]?.includes('v'))
          throw new SyntaxError('Invalid regular expression flags');
        return new target(...args);
      },
    }),
  );
}

describe('where RegExp has no v flag', () => {
  beforeEach(() => {
    withoutVFlag();
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('still loads, and tells every kind of emoji from text', async () => {
    const rough = await import('./reaction.js');
    for (const emoji of EMOJI)
      expect(rough.isReactionEmoji(emoji), emoji).toBe(true);
    // A rougher rule: it lets through any two flag letters and any
    // ZWJ join, which a device with the exact rule then drops.
    const loose = ['\u{1F1E6}\u{1F1E6}', '\u{1F44D}\u200d\u{1F44D}'];
    for (const value of JUNK.filter((junk) => !loose.includes(junk)))
      expect(
        rough.isReactionEmoji(value),
        JSON.stringify(value.slice(0, 20)),
      ).toBe(false);
    const ciphertext = await rough.encryptReaction({
      ...where,
      emoji: '\u{1F525}',
      sentAt,
    });
    expect((await rough.decryptReaction({ ...where, ciphertext })).emoji).toBe(
      '\u{1F525}',
    );
  });
});
