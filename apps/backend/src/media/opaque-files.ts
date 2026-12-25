import { randomBytes } from 'node:crypto';
import { Injectable, type StreamableFile } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDisk, serveFile, type StorageDisk } from '@nestjs/storage';
import { z } from 'zod';
import type { Env } from '../config/env.schema.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { IMMUTABLE, MEDIA_DISK } from './media-storage.js';

/** Random bytes in a file's path: 256 bits, so only a link finds it. */
const NAME_BYTES = 32;

/** The hex digits of them that name its folders; the rest name the file. */
const FOLDER_DIGITS = 32;

/**
 * Where a new file goes: `e2ee/{32 hex digits in folders of three}/{32 more}`,
 * laid out as pictures are (`newStorageKey`), which keeps each folder of a
 * local disk small. All of it is random: nothing in it tells when or whose.
 */
function newOpaqueKey(): string {
  const name = randomBytes(NAME_BYTES).toString('hex');
  const folders = name
    .slice(0, FOLDER_DIGITS)
    .match(/.{1,3}/g)!
    .join('/');
  return `e2ee/${folders}/${name.slice(FOLDER_DIGITS)}`;
}

/**
 * The key of a file `OpaqueFiles` stored: what `put()` makes, or made
 * before it used folders (`e2ee/{64 hex digits}`), as those files stay
 * where they are.
 */
export const opaqueKeySchema = z
  .string()
  .regex(
    /^e2ee\/(?:(?:[0-9a-f]{3}\/){10}[0-9a-f]{2}\/[0-9a-f]{32}|[0-9a-f]{64})$/,
    'Not an encrypted file',
  );

/**
 * Files the server can't read, on the media disk: what people's devices
 * encrypted for a message. Bytes under a random name, with no type, name
 * or owner; never processed, and served only as a download. Whoever has a
 * file's link gets its ciphertext, which is useless without the key in
 * the message.
 */
@Injectable()
export class OpaqueFiles {
  private readonly publicUrl: string | undefined;
  private readonly prefix: string;

  constructor(
    @InjectDisk(MEDIA_DISK) private readonly disk: StorageDisk,
    config: ConfigService<Env, true>,
    private readonly urls: InstanceUrls,
  ) {
    const s3 = config.get('MEDIA_STORAGE', { infer: true }) === 's3';
    this.publicUrl = config.get('MEDIA_PUBLIC_URL', { infer: true });
    this.prefix = (s3 && config.get('S3_PREFIX', { infer: true })) || '';
  }

  /** Stores the bytes under a new random key, which it answers. */
  async put(bytes: Buffer): Promise<string> {
    const key = newOpaqueKey();
    await this.disk.put(key, bytes, {
      contentType: 'application/octet-stream',
      cacheControl: IMMUTABLE,
    });
    return key;
  }

  /** Missing files are fine. */
  async delete(storageKeys: readonly string[]): Promise<void> {
    if (storageKeys.length > 0) await this.disk.delete([...storageKeys]);
  }

  /**
   * Where a device downloads the file: under MEDIA_PUBLIC_URL when the
   * files are public there, else the app's own `/media/{key}`.
   */
  link(storageKey: string): string {
    return this.publicUrl
      ? `${this.publicUrl}/${this.prefix}${storageKey}`
      : this.urls.media(storageKey);
  }

  /**
   * Streams the file (a key `opaqueKeySchema` let through) as the
   * response: bytes to save, never shown, cacheable for good unless
   * `cacheControl` says otherwise (an answer for one asker alone). A
   * missing one is a `NotFoundException`.
   */
  serve(
    storageKey: string,
    req: unknown,
    res: unknown,
    cacheControl = IMMUTABLE,
  ): Promise<StreamableFile | undefined> {
    return serveFile(this.disk, storageKey, {
      req,
      res,
      disposition: 'attachment',
      cacheControl,
    });
  }
}
