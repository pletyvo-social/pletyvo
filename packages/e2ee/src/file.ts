import { aesGcmDecrypt, aesGcmEncrypt, importAesKey } from './aead.js';
import { type Bytes, concat, equalBytes, randomBytes, u32be } from './bytes.js';
import {
  FILE_CHUNK_BYTES,
  FILE_HEADER_BYTES,
  FILE_MAGIC,
  MAX_ENCRYPTED_FILE_BYTES,
  MAX_FILE_BYTES,
} from './constants.js';
import { E2eeError } from './errors.js';

const TAG_BYTES = 16;
/** A whole chunk once encrypted. */
const SEALED_CHUNK_BYTES = FILE_CHUNK_BYTES + TAG_BYTES;

// The format: a 12-byte header (the magic, then 7 random bytes), then the
// file in chunks of 65536 bytes, each under AES-256-GCM. A chunk's nonce
// is the header's 7 random bytes, the chunk's index and whether it is the
// last one, and every chunk is bound to the header. So chunks cannot be
// cut off, reordered, repeated or taken from another file without the
// decryption failing. An empty file is one empty last chunk.

/** A new key for one file: 32 random bytes, sent inside the message. */
export function generateFileKey(): Bytes {
  return randomBytes(32);
}

/** How many bytes a file of `plainBytes` takes once encrypted. */
export function encryptedFileSize(plainBytes: number): number {
  const chunks = Math.max(1, Math.ceil(plainBytes / FILE_CHUNK_BYTES));
  return FILE_HEADER_BYTES + plainBytes + TAG_BYTES * chunks;
}

function newHeader(): Bytes {
  return concat(FILE_MAGIC, randomBytes(FILE_HEADER_BYTES - FILE_MAGIC.length));
}

function isHeader(header: Uint8Array): boolean {
  return (
    header.length === FILE_HEADER_BYTES &&
    equalBytes(header.subarray(0, FILE_MAGIC.length), FILE_MAGIC)
  );
}

function nonceOf(header: Uint8Array, index: number, last: boolean): Bytes {
  return concat(
    header.subarray(FILE_MAGIC.length),
    u32be(index),
    Uint8Array.of(last ? 1 : 0),
  );
}

const corrupt = () => new E2eeError('file_corrupt');

async function openChunk(
  key: CryptoKey,
  header: Uint8Array,
  index: number,
  last: boolean,
  sealed: Uint8Array,
): Promise<Bytes> {
  if (sealed.length < TAG_BYTES) throw corrupt();
  try {
    return await aesGcmDecrypt(
      key,
      nonceOf(header, index, last),
      sealed,
      header,
    );
  } catch {
    throw corrupt();
  }
}

/** A whole file, encrypted. Throws `file_too_large` over 25 MiB. */
export async function encryptFile(
  key: Uint8Array,
  plain: Uint8Array,
): Promise<Bytes> {
  const aesKey = await importAesKey(key);
  if (plain.length > MAX_FILE_BYTES) throw new E2eeError('file_too_large');
  const header = newHeader();
  const parts: Uint8Array[] = [header];
  const chunks = Math.max(1, Math.ceil(plain.length / FILE_CHUNK_BYTES));
  for (let index = 0; index < chunks; index++) {
    const from = index * FILE_CHUNK_BYTES;
    parts.push(
      await aesGcmEncrypt(
        aesKey,
        nonceOf(header, index, index === chunks - 1),
        plain.subarray(from, from + FILE_CHUNK_BYTES),
        header,
      ),
    );
  }
  return concat(...parts);
}

/**
 * A whole encrypted file, decrypted. Throws `file_corrupt` when it is not
 * exactly what `encryptFile` wrote under this key.
 */
export async function decryptFile(
  key: Uint8Array,
  encrypted: Uint8Array,
): Promise<Bytes> {
  const aesKey = await importAesKey(key);
  if (encrypted.length > MAX_ENCRYPTED_FILE_BYTES)
    throw new E2eeError('file_too_large');
  const header = encrypted.subarray(0, FILE_HEADER_BYTES);
  const body = encrypted.subarray(FILE_HEADER_BYTES);
  if (!isHeader(header) || body.length < TAG_BYTES) throw corrupt();
  const chunks = Math.ceil(body.length / SEALED_CHUNK_BYTES);
  const parts: Uint8Array[] = [];
  for (let index = 0; index < chunks; index++) {
    const from = index * SEALED_CHUNK_BYTES;
    parts.push(
      await openChunk(
        aesKey,
        header,
        index,
        index === chunks - 1,
        body.subarray(from, from + SEALED_CHUNK_BYTES),
      ),
    );
  }
  return concat(...parts);
}

/**
 * Encrypts a file as it is read, a chunk at a time: pipe the file's bytes
 * through it and upload what comes out. The same format as `encryptFile`.
 */
export function encryptFileStream(
  key: Uint8Array,
): TransformStream<Uint8Array, Uint8Array> {
  const aesKey = importAesKey(key);
  const header = newHeader();
  let pending: Uint8Array = new Uint8Array(0);
  let index = 0;
  let total = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    start(controller) {
      controller.enqueue(header);
    },
    async transform(piece, controller) {
      total += piece.length;
      if (total > MAX_FILE_BYTES) throw new E2eeError('file_too_large');
      pending = concat(pending, piece);
      // One chunk is held back: only the end tells which chunk is the last.
      while (pending.length > FILE_CHUNK_BYTES) {
        controller.enqueue(
          await aesGcmEncrypt(
            await aesKey,
            nonceOf(header, index++, false),
            pending.subarray(0, FILE_CHUNK_BYTES),
            header,
          ),
        );
        pending = pending.slice(FILE_CHUNK_BYTES);
      }
    },
    async flush(controller) {
      controller.enqueue(
        await aesGcmEncrypt(
          await aesKey,
          nonceOf(header, index, true),
          pending,
          header,
        ),
      );
    },
  });
}

/**
 * Decrypts a file as it is downloaded. Chunks come out as soon as each is
 * checked; whether the file is whole is known only at the end, where a
 * file cut short errors with `file_corrupt`. So wait for the stream to
 * finish before trusting or showing what it gave.
 */
export function decryptFileStream(
  key: Uint8Array,
): TransformStream<Uint8Array, Uint8Array> {
  const aesKey = importAesKey(key);
  let header: Uint8Array | null = null;
  let pending: Uint8Array = new Uint8Array(0);
  let index = 0;
  let total = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    async transform(piece, controller) {
      total += piece.length;
      if (total > MAX_ENCRYPTED_FILE_BYTES)
        throw new E2eeError('file_too_large');
      pending = concat(pending, piece);
      if (!header) {
        if (pending.length < FILE_HEADER_BYTES) return;
        header = pending.slice(0, FILE_HEADER_BYTES);
        if (!isHeader(header)) throw corrupt();
        pending = pending.slice(FILE_HEADER_BYTES);
      }
      // As when encrypting: the chunk at the end is the last one.
      while (pending.length > SEALED_CHUNK_BYTES) {
        controller.enqueue(
          await openChunk(
            await aesKey,
            header,
            index++,
            false,
            pending.subarray(0, SEALED_CHUNK_BYTES),
          ),
        );
        pending = pending.slice(SEALED_CHUNK_BYTES);
      }
    },
    async flush(controller) {
      if (!header) throw corrupt();
      controller.enqueue(
        await openChunk(await aesKey, header, index, true, pending),
      );
    },
  });
}
