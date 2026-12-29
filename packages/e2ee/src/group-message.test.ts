import { describe, expect, it } from 'vitest';
import { hkdf, seal } from './aead.js';
import { encodeFields, fromBase64Url, utf8, uuidBytes } from './bytes.js';
import {
  decryptGroupMessage,
  decryptGroupReaction,
  encryptGroupMessage,
  encryptGroupReaction,
  GROUP_REACTION_CIPHERTEXT_BYTES,
  GROUP_SIGNED_OVERHEAD_BYTES,
} from './group-message.js';
import type { TextPayload } from './message.js';
import { codeOf, counting, flip, testPerson, unhex } from './testing.js';
import vectors from './vectors.json' with { type: 'json' };

const alice = testPerson('alice', 0);
const bob = testPerson('bob', 100);
const chatKey = counting(32, 7);
const ids = {
  groupId: '0193c1a0-0000-7000-8000-00000000aaaa',
  keyId: '0193c1a0-0000-7000-8000-000000000001',
  clientId: '0193c1a0-0000-7000-8000-000000000002',
};
const OTHER = '0193c1a0-0000-7000-8000-0000000000ff';
const text = (value: string): TextPayload => ({
  v: 1,
  type: 'text',
  text: value,
  sentAt: '2026-12-29T12:00:00.000Z',
  attachments: [],
});
const write = (payload = text('ok'), sender = alice) =>
  encryptGroupMessage({ ...ids, chatKey, sender, payload });
const read = (
  ciphertext: Uint8Array,
  change: Partial<Parameters<typeof decryptGroupMessage>[0]> = {},
) =>
  decryptGroupMessage({
    ...ids,
    chatKey,
    senderRecord: alice.record,
    ciphertext,
    ...change,
  });

describe('group message', () => {
  it('says what its sender wrote', async () => {
    expect(await read(await write(text('Привіт 🧶')))).toEqual(
      text('Привіт 🧶'),
    );
    const sticker = {
      v: 1 as const,
      type: 'sticker' as const,
      sticker: { id: OTHER, caption: 'hi' },
      sentAt: '2026-12-29T12:00:00.000Z',
    };
    expect(
      await read(
        await encryptGroupMessage({
          ...ids,
          chatKey,
          sender: alice,
          payload: sticker,
        }),
      ),
    ).toEqual(sticker);
  });

  it('gives away a size bucket, not a length', async () => {
    expect(await write(text('ok'))).toHaveLength(3657);
    expect(await write(text('a'.repeat(100)))).toHaveLength(3657);
    expect(await write(text('a'.repeat(300)))).toHaveLength(
      512 + GROUP_SIGNED_OVERHEAD_BYTES,
    );
  });

  // Every member holds the chat key: only the signature tells who wrote.
  it("is not taken for another member's, whoever holds the key", async () => {
    expect(
      await codeOf(async () =>
        read(await write(text('I quit'), { ...bob, actor: alice.actor })),
      ),
    ).toBe('decrypt_failed');
  });

  it('does not open elsewhere: another message, key, group or sender', async () => {
    const ciphertext = await write();
    for (const change of [
      { clientId: OTHER },
      { keyId: OTHER },
      { groupId: OTHER },
      { senderRecord: bob.record },
      { chatKey: counting(32, 8) },
      { ciphertext: flip(ciphertext, 40) },
    ])
      expect(await codeOf(() => read(ciphertext, change))).toBe(
        'decrypt_failed',
      );
  });

  it('never carries a change of retention: the server sets that for all', async () => {
    const payload = {
      v: 1 as const,
      type: 'retention' as const,
      value: '1d',
      sentAt: '2026-12-29T12:00:00.000Z',
    };
    expect(
      await codeOf(() =>
        encryptGroupMessage({ ...ids, chatKey, sender: alice, payload }),
      ),
    ).toBe('invalid_input');
  });

  it('refuses one sealed with the key and no signature', async () => {
    const label = utf8('pletyvo/e2ee/v1/group-message');
    const sealed = await seal(
      hkdf(chatKey, uuidBytes(ids.clientId), label),
      new Uint8Array(256),
      encodeFields(label),
    );
    expect(await codeOf(() => read(sealed))).toBe('decrypt_failed');
  });
});

describe('group reaction', () => {
  const on = {
    groupId: ids.groupId,
    keyId: ids.keyId,
    chatKey,
    messageSender: alice.actor,
    messageClientId: ids.clientId,
  };
  const react = (reactor = bob, emoji = '👍') =>
    encryptGroupReaction({
      ...on,
      reactor,
      emoji,
      sentAt: '2026-12-29T12:00:00.000Z',
    });

  it('says one emoji of the person who gave it, at one size', async () => {
    const thumbs = await react();
    const family = await react(bob, '👨‍👩‍👧‍👦');
    expect(thumbs).toHaveLength(GROUP_REACTION_CIPHERTEXT_BYTES);
    expect(family).toHaveLength(3657);
    expect(
      (
        await decryptGroupReaction({
          ...on,
          reactorRecord: bob.record,
          ciphertext: family,
        })
      ).emoji,
    ).toBe('👨‍👩‍👧‍👦');
  });

  it("is nobody else's, and on no other message", async () => {
    const forged = await react({ ...bob, actor: alice.actor });
    expect(
      await codeOf(() =>
        decryptGroupReaction({
          ...on,
          reactorRecord: alice.record,
          ciphertext: forged,
        }),
      ),
    ).toBe('decrypt_failed');
    const mine = await react();
    expect(
      await codeOf(() =>
        decryptGroupReaction({
          ...on,
          messageClientId: OTHER,
          reactorRecord: bob.record,
          ciphertext: mine,
        }),
      ),
    ).toBe('decrypt_failed');
  });

  it('is one emoji and nothing else', async () => {
    expect(await codeOf(() => react(bob, 'no'))).toBe('invalid_input');
  });
});

describe('the fixed vectors', () => {
  it('open to the stored message and reaction', async () => {
    const message = vectors.groupMessage;
    expect(
      await decryptGroupMessage({
        groupId: message.groupId,
        chatKey: unhex(message.chatKey),
        keyId: message.keyId,
        clientId: message.clientId,
        senderRecord: alice.record,
        ciphertext: fromBase64Url(message.ciphertext),
      }),
    ).toEqual(message.payload);
    const reaction = vectors.groupReaction;
    expect(
      await decryptGroupReaction({
        groupId: reaction.groupId,
        chatKey: unhex(reaction.chatKey),
        keyId: reaction.keyId,
        messageSender: reaction.messageSender,
        messageClientId: reaction.messageClientId,
        reactorRecord: bob.record,
        ciphertext: fromBase64Url(reaction.ciphertext),
      }),
    ).toEqual(reaction.payload);
  });
});
