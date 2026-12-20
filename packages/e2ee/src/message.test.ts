import { describe, expect, it } from 'vitest';
import { hkdf, seal } from './aead.js';
import {
  concat,
  encodeFields,
  fromBase64Url,
  toBase64Url,
  u32be,
  utf8,
  uuidBytes,
} from './bytes.js';
import { PADDING_BUCKETS } from './constants.js';
import {
  type RetentionPayload,
  type TextPayload,
  decryptMessage,
  encryptMessage,
} from './message.js';
import { codeOf, counting, flip, unhex } from './testing.js';
import vectors from './vectors.json' with { type: 'json' };

const chatKey = counting(32, 40);
const keyId = '0193c1a0-0000-7000-8000-000000000001';
const clientId = '0193c1a0-1111-7000-8000-000000000001';
const sender = 'https://a.example/users/alice';
const where = { chatKey, keyId, clientId, sender };

const payload = (text: string): TextPayload => ({
  v: 1,
  type: 'text',
  text,
  sentAt: '2026-12-16T12:00:00.000Z',
  attachments: [],
});

/** A payload whose JSON is exactly `bytes` long (ASCII text). */
const payloadOf = (bytes: number): TextPayload => {
  const empty = utf8(JSON.stringify(payload(''))).length;
  return payload('a'.repeat(bytes - empty));
};

/** Whatever JSON, padded to `bucket` and sealed as a message is. */
const sealedByHand = (json: unknown, bucket = 256) => {
  const body = utf8(JSON.stringify(json));
  const padded = new Uint8Array(bucket);
  padded.set(concat(u32be(body.length), body));
  const label = utf8('pletyvo/e2ee/v1/message');
  return seal(
    hkdf(chatKey, uuidBytes(clientId), label),
    padded,
    encodeFields(label, uuidBytes(keyId), uuidBytes(clientId), utf8(sender)),
  );
};

describe('a message', () => {
  it('decrypts to what was encrypted', async () => {
    const sent: TextPayload = {
      ...payload('hello'),
      attachments: [
        {
          id: '0193c1a0-2222-7000-8000-000000000001',
          key: toBase64Url(counting(32, 90)),
          name: 'звіт.pdf',
          type: 'application/pdf',
          size: 200000,
        },
      ],
    };
    const ciphertext = await encryptMessage({ ...where, payload: sent });
    expect(await decryptMessage({ ...where, ciphertext })).toEqual(sent);
  });

  it('has the size of a padding bucket plus 28 bytes, whatever the text', async () => {
    for (const text of ['', 'hi', 'a'.repeat(300), 'я'.repeat(3000)]) {
      const ciphertext = await encryptMessage({
        ...where,
        payload: payload(text),
      });
      expect(PADDING_BUCKETS).toContain(ciphertext.length - 28);
    }
  });

  it('is never encrypted the same way twice', async () => {
    const one = await encryptMessage({ ...where, payload: payload('hello') });
    const two = await encryptMessage({ ...where, payload: payload('hello') });
    expect(one).not.toEqual(two);
  });

  it('does not show its text', async () => {
    const ciphertext = await encryptMessage({
      ...where,
      payload: payload('attack at dawn'),
    });
    expect(new TextDecoder().decode(ciphertext)).not.toContain('attack');
  });

  it('opens only as this message, from this sender, under this key', async () => {
    const ciphertext = await encryptMessage({
      ...where,
      payload: payload('hello'),
    });
    const failed = 'decrypt_failed';
    const open = (
      changes: Partial<typeof where> & { ciphertext?: Uint8Array },
    ) => codeOf(() => decryptMessage({ ...where, ciphertext, ...changes }));
    expect(await open({ keyId: '0193c1a0-0000-7000-8000-000000000002' })).toBe(
      failed,
    );
    expect(
      await open({ clientId: '0193c1a0-1111-7000-8000-000000000002' }),
    ).toBe(failed);
    expect(await open({ sender: 'https://b.example/users/bob' })).toBe(failed);
    expect(await open({ chatKey: counting(32, 41) })).toBe(failed);
    expect(await open({ ciphertext: flip(ciphertext, 0) })).toBe(failed);
    expect(await open({ ciphertext: flip(ciphertext, 100) })).toBe(failed);
    expect(await open({ ciphertext: ciphertext.slice(0, 20) })).toBe(failed);
    expect(await open({})).toBeNull();
  });

  it('says so when it is of a newer format or kind', async () => {
    const newer = await sealedByHand({ ...payload('x'), v: 2 });
    expect(
      await codeOf(() => decryptMessage({ ...where, ciphertext: newer })),
    ).toBe('unsupported_version');
    const reaction = await sealedByHand({ ...payload('x'), type: 'reaction' });
    expect(
      await codeOf(() => decryptMessage({ ...where, ciphertext: reaction })),
    ).toBe('unsupported_type');
  });

  it('refuses padding or a payload that is not what this code writes', async () => {
    const failed = 'decrypt_failed';
    const tooLong = new Uint8Array(256);
    tooLong.set(u32be(253));
    const label = utf8('pletyvo/e2ee/v1/message');
    const sealRaw = (padded: Uint8Array) =>
      seal(
        hkdf(chatKey, uuidBytes(clientId), label),
        padded,
        encodeFields(
          label,
          uuidBytes(keyId),
          uuidBytes(clientId),
          utf8(sender),
        ),
      );
    const dirty = new Uint8Array(256);
    const body = utf8(JSON.stringify(payload('x')));
    dirty.set(concat(u32be(body.length), body));
    dirty[255] = 1;
    for (const ciphertext of [
      await sealRaw(tooLong),
      await sealRaw(dirty),
      await sealRaw(new Uint8Array(100)),
      await sealedByHand('just a string'),
      await sealedByHand({ ...payload('x'), text: 7 }),
      await sealedByHand({ ...payload('x'), attachments: [{ id: 'x' }] }),
    ])
      expect(await codeOf(() => decryptMessage({ ...where, ciphertext }))).toBe(
        failed,
      );
  });

  it('refuses to encrypt what is not a text payload', async () => {
    const wrong = {
      ...payload('x'),
      type: 'reaction',
    } as unknown as TextPayload;
    expect(
      await codeOf(() => encryptMessage({ ...where, payload: wrong })),
    ).toBe('invalid_input');
    expect(
      await codeOf(() =>
        encryptMessage({
          ...where,
          chatKey: counting(31),
          payload: payload('x'),
        }),
      ),
    ).toBe('invalid_input');
  });
});

describe('a retention change', () => {
  const change = (value: string): RetentionPayload => ({
    v: 1,
    type: 'retention',
    value,
    sentAt: '2026-12-18T12:00:00.000Z',
  });

  it('decrypts to what was encrypted', async () => {
    for (const value of ['0', '10m', '7d', '3650d']) {
      const ciphertext = await encryptMessage({
        ...where,
        payload: change(value),
      });
      expect(await decryptMessage({ ...where, ciphertext })).toEqual(
        change(value),
      );
    }
  });

  it('is refused with a value that is no retention', async () => {
    for (const value of ['3h', '07d', '', '1.5d']) {
      expect(
        await codeOf(() =>
          encryptMessage({ ...where, payload: change(value) }),
        ),
      ).toBe('invalid_input');
      const ciphertext = await sealedByHand(change(value));
      expect(await codeOf(() => decryptMessage({ ...where, ciphertext }))).toBe(
        'decrypt_failed',
      );
    }
  });
});

describe('a message at the edges', () => {
  it('with no text: 284 bytes', async () => {
    const ciphertext = await encryptMessage({ ...where, payload: payload('') });
    expect(ciphertext).toHaveLength(284);
    expect(await decryptMessage({ ...where, ciphertext })).toEqual(payload(''));
  });

  it('fills a bucket exactly at 252 bytes of JSON, and takes the next one at 253', async () => {
    const fits = payloadOf(252);
    expect(utf8(JSON.stringify(fits))).toHaveLength(252);
    const exact = await encryptMessage({ ...where, payload: fits });
    expect(exact).toHaveLength(256 + 28);
    expect(await decryptMessage({ ...where, ciphertext: exact })).toEqual(fits);

    const over = await encryptMessage({ ...where, payload: payloadOf(253) });
    expect(over).toHaveLength(512 + 28);
    expect(await decryptMessage({ ...where, ciphertext: over })).toEqual(
      payloadOf(253),
    );
  });

  it('keeps Ukrainian and emoji byte for byte', async () => {
    const text = 'Привіт, як справи? 👋🏽';
    const ciphertext = await encryptMessage({
      ...where,
      payload: payload(text),
    });
    const back = await decryptMessage({ ...where, ciphertext });
    if (back.type !== 'text') throw new Error('expected a text payload');
    expect(back.text).toBe(text);
    expect(utf8(back.text)).toEqual(utf8(text));
  });

  it('takes 32736 bytes of JSON, the largest ciphertext the server stores, and no more', async () => {
    const largest = payloadOf(32736);
    const ciphertext = await encryptMessage({ ...where, payload: largest });
    expect(ciphertext).toHaveLength(32768);
    expect(await decryptMessage({ ...where, ciphertext })).toEqual(largest);
    expect(
      await codeOf(() =>
        encryptMessage({ ...where, payload: payloadOf(32737) }),
      ),
    ).toBe('message_too_long');
  });
});

describe('the fixed vector', () => {
  it('decrypts to the stored payload', async () => {
    const stored = vectors.message;
    expect(
      await decryptMessage({
        chatKey: unhex(stored.chatKey),
        keyId: stored.keyId,
        clientId: stored.clientId,
        sender: stored.sender,
        ciphertext: fromBase64Url(stored.ciphertext),
      }),
    ).toEqual(stored.payload);
  });

  it('decrypts the retention change to its stored payload', async () => {
    const stored = vectors.retentionMessage;
    expect(
      await decryptMessage({
        chatKey: unhex(stored.chatKey),
        keyId: stored.keyId,
        clientId: stored.clientId,
        sender: stored.sender,
        ciphertext: fromBase64Url(stored.ciphertext),
      }),
    ).toEqual(stored.payload);
  });
});

it('sends only an id and caption for a sticker', async () => {
  const sticker = { id: keyId, caption: 'Кіт', url: 'https://invalid.example' };
  const data = {
    v: 1,
    type: 'sticker',
    sentAt: '2026-12-20T10:00:00Z',
    sticker,
  } as const;
  const ciphertext = await encryptMessage({ ...where, payload: data });
  const decoded = await decryptMessage({ ...where, ciphertext });
  expect(decoded).toEqual({ ...data, sticker: { id: keyId, caption: 'Кіт' } });
  expect(
    await codeOf(() =>
      encryptMessage({
        ...where,
        payload: { ...data, sticker: { ...sticker, id: '../path' } },
      }),
    ),
  ).toBe('invalid_input');
  expect(
    await decryptMessage({ ...where, ciphertext: await sealedByHand(data) }),
  ).toEqual(decoded);
  const stored = vectors.stickerMessage;
  expect(
    await decryptMessage({
      ...where,
      ciphertext: fromBase64Url(stored.ciphertext),
    }),
  ).toEqual(stored.payload);
});
