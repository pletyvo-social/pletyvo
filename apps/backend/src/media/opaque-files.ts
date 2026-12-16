import { randomBytes } from 'node:crypto';
import { Injectable, type StreamableFile } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDisk, serveFile, type StorageDisk } from '@nestjs/storage';
import { z } from 'zod';
import type { Env } from '../config/env.schema.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { IMMUTABLE, MEDIA_DISK } from './media-storage.js';

/** Random bytes in a file's name: 256 bits, so only a link finds it. */
const NAME_BYTES = 32;

/** The key of a file `OpaqueFiles` stored: only what `put()` makes. */
export const opaqueKeySchema = z
  .string()
  .regex(/^e2ee\/[0-9a-f]{64}$/, 'Not an encrypted file');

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
    const key = `e2ee/${randomBytes(NAME_BYTES).toString('hex')}`;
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
