import { describe, expect, it } from 'vitest';
import { concat, fromBase64Url } from './bytes.js';
import { FILE_MAGIC } from './constants.js';
import {
  decryptFile,
  decryptFileStream,
  encryptFile,
  encryptFileStream,
  encryptedFileSize,
  generateFileKey,
} from './file.js';
import { codeOf, counting, flip, hex, unhex } from './testing.js';
import vectors from './vectors.json' with { type: 'json' };

const key = counting(32, 60);
/** Bytes that never repeat with the chunk size, so a moved chunk shows. */
const fileOf = (length: number) =>
  Uint8Array.from(
    { length },
    (_, i) => (i * 31 + (i >> 8) * 7 + (i >> 16)) & 0xff,
  );

const CHUNK = 65536;
const SEALED_CHUNK = CHUNK + 16;

/** `input` through `stream`, written in pieces of `pieceSize` bytes. */
async function through(
  input: Uint8Array,
  pieceSize: number,
  stream: TransformStream<Uint8Array, Uint8Array>,
): Promise<Uint8Array> {
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < input.length; at += pieceSize)
        controller.enqueue(input.subarray(at, at + pieceSize));
      controller.close();
    },
  });
  const reader = source.pipeThrough(stream).getReader();
  const parts: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return concat(...parts);
    parts.push(value);
  }
}

describe('an encrypted file', () => {
  it('decrypts to the same bytes', async () => {
    const plain = fileOf(1000);
    const encrypted = await encryptFile(key, plain);
    expect(await decryptFile(key, encrypted)).toEqual(plain);
  });

  it('starts with the format`s magic and has the size the formula gives', async () => {
    const encrypted = await encryptFile(key, fileOf(1000));
    expect(encrypted.subarray(0, 5)).toEqual(FILE_MAGIC);
    expect(encrypted).toHaveLength(encryptedFileSize(1000));
    expect(encryptedFileSize(1000)).toBe(12 + 1000 + 16);
    expect(encryptedFileSize(26214400)).toBe(26220812);
  });

  it('is never encrypted the same way twice, and does not show its bytes', async () => {
    const plain = fileOf(1000);
    const one = await encryptFile(key, plain);
    const two = await encryptFile(key, plain);
    expect(one).not.toEqual(two);
    expect(hex(one)).not.toContain(hex(plain.subarray(100, 116)));
  });

  it('has a key of 32 random bytes', () => {
    expect(generateFileKey()).toHaveLength(32);
    expect(generateFileKey()).not.toEqual(generateFileKey());
  });

  it('stays shut for another key', async () => {
    const encrypted = await encryptFile(key, fileOf(1000));
    expect(await codeOf(() => decryptFile(counting(32, 61), encrypted))).toBe(
      'file_corrupt',
    );
  });

  it('refuses a changed byte anywhere: header, chunk or tag', async () => {
    const encrypted = await encryptFile(key, fileOf(1000));
    for (const index of [0, 4, 8, 12, 500, encrypted.length - 1])
      expect(
        await codeOf(() => decryptFile(key, flip(encrypted, index))),
        `byte ${index}`,
      ).toBe('file_corrupt');
  });

  it('refuses a file cut short, with its last chunk gone', async () => {
    const encrypted = await encryptFile(key, fileOf(CHUNK * 2 + 10));
    const cut = encrypted.slice(0, 12 + SEALED_CHUNK * 2);
    expect(await codeOf(() => decryptFile(key, cut))).toBe('file_corrupt');
    expect(await codeOf(() => decryptFile(key, encrypted.slice(0, 12)))).toBe(
      'file_corrupt',
    );
    expect(await codeOf(() => decryptFile(key, encrypted.slice(0, 5)))).toBe(
      'file_corrupt',
    );
  });

  it('refuses chunks in another order', async () => {
    const encrypted = await encryptFile(key, fileOf(CHUNK * 2 + 10));
    const first = encrypted.slice(12, 12 + SEALED_CHUNK);
    const second = encrypted.slice(12 + SEALED_CHUNK, 12 + SEALED_CHUNK * 2);
    const swapped = concat(
      encrypted.slice(0, 12),
      second,
      first,
      encrypted.slice(12 + SEALED_CHUNK * 2),
    );
    expect(swapped).toHaveLength(encrypted.length);
    expect(await codeOf(() => decryptFile(key, swapped))).toBe('file_corrupt');
  });

  it('refuses a chunk added from another file under the same key', async () => {
    const encrypted = await encryptFile(key, fileOf(CHUNK));
    const other = await encryptFile(key, fileOf(10));
    const spliced = concat(encrypted, other.slice(12));
    expect(await codeOf(() => decryptFile(key, spliced))).toBe('file_corrupt');
    const prefixed = concat(
      encrypted.slice(0, 12),
      other.slice(12),
      encrypted.slice(12),
    );
    expect(await codeOf(() => decryptFile(key, prefixed))).toBe('file_corrupt');
  });

  it('refuses a file over 25 MiB, and a key of the wrong size', async () => {
    expect(
      await codeOf(() => encryptFile(key, new Uint8Array(26214400 + 1))),
    ).toBe('file_too_large');
    expect(await codeOf(() => encryptFile(counting(31), fileOf(10)))).toBe(
      'invalid_input',
    );
  });
});

describe('a file at the edges', () => {
  for (const [length, size] of [
    [0, 28],
    [CHUNK, 65564],
    [CHUNK + 1, 65581],
  ] as const)
    it(`${length} bytes: ${size} encrypted, and back`, async () => {
      const plain = fileOf(length);
      const encrypted = await encryptFile(key, plain);
      expect(encrypted).toHaveLength(size);
      expect(encryptedFileSize(length)).toBe(size);
      expect(await decryptFile(key, encrypted)).toEqual(plain);
    });
});

describe('a file as a stream', () => {
  it('encrypts in pieces to what decryptFile opens', async () => {
    for (const length of [0, 1000, CHUNK, CHUNK * 2 + 10]) {
      const plain = fileOf(length);
      const encrypted = await through(plain, 1000, encryptFileStream(key));
      expect(encrypted).toHaveLength(encryptedFileSize(length));
      expect(await decryptFile(key, encrypted)).toEqual(plain);
    }
  });

  it('decrypts in pieces what encryptFile wrote', async () => {
    for (const length of [0, 1000, CHUNK, CHUNK * 2 + 10]) {
      const plain = fileOf(length);
      const encrypted = await encryptFile(key, plain);
      expect(await through(encrypted, 777, decryptFileStream(key))).toEqual(
        plain,
      );
    }
  });

  it('errors when the stream ends before the last chunk', async () => {
    const encrypted = await encryptFile(key, fileOf(CHUNK * 2 + 10));
    const cut = encrypted.slice(0, 12 + SEALED_CHUNK * 2);
    expect(await codeOf(() => through(cut, 777, decryptFileStream(key)))).toBe(
      'file_corrupt',
    );
    expect(
      await codeOf(() =>
        through(encrypted.slice(0, 7), 777, decryptFileStream(key)),
      ),
    ).toBe('file_corrupt');
  });

  it('errors on a changed byte and on another key', async () => {
    const encrypted = await encryptFile(key, fileOf(3000));
    expect(
      await codeOf(() =>
        through(flip(encrypted, 2000), 777, decryptFileStream(key)),
      ),
    ).toBe('file_corrupt');
    expect(
      await codeOf(() =>
        through(encrypted, 777, decryptFileStream(counting(32, 61))),
      ),
    ).toBe('file_corrupt');
  });
});

describe('the fixed vector', () => {
  it('decrypts the stored 3-byte file', async () => {
    const stored = vectors.file;
    expect(
      await decryptFile(unhex(stored.key), fromBase64Url(stored.encrypted)),
    ).toEqual(unhex(stored.plain));
    expect(stored.plain).toBe('010203');
  });
});
