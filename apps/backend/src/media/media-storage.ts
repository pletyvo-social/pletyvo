import { resolve } from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  InjectDisk,
  LocalDisk,
  S3Disk,
  serveFile,
  type StorageDisk,
} from '@nestjs/storage';
import type { StreamableFile } from '@nestjs/common';
import type { Env } from '../config/env.schema.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import {
  MEDIA_VARIANTS,
  type MediaVariant,
  STORED_TYPE,
} from './media-options.js';
import type { ProcessedImage } from './image-processing.js';

export const MEDIA_DISK = 'media';

/** A variant's file never changes: a new picture gets a new id. */
export const IMMUTABLE = 'public, max-age=31536000, immutable';

type MediaEnv = Pick<
  Env,
  | 'MEDIA_STORAGE'
  | 'MEDIA_DIR'
  | 'S3_ENDPOINT'
  | 'S3_REGION'
  | 'S3_BUCKET'
  | 'S3_ACCESS_KEY_ID'
  | 'S3_SECRET_ACCESS_KEY'
  | 'S3_FORCE_PATH_STYLE'
  | 'S3_PREFIX'
>;

/**
 * The disk media lives on, from the configuration: a local directory, or a
 * bucket in any S3-compatible store (AWS, R2, MinIO, B2, ...). Credentials
 * come from the configuration only, never from code.
 */
export function createMediaDisk(env: MediaEnv): StorageDisk {
  if (env.MEDIA_STORAGE === 's3') {
    return new S3Disk({
      bucket: env.S3_BUCKET!,
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      prefix: env.S3_PREFIX,
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY_ID!,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
      },
    });
  }
  return new LocalDisk({ root: resolve(env.MEDIA_DIR) });
}

/** A picture's file as stored: `{storageKey}/{variant}.webp`. */
export function variantKey(storageKey: string, variant: MediaVariant): string {
  return `${storageKey}/${variant}.webp`;
}

/**
 * Builds links to pictures: under MEDIA_PUBLIC_URL when the files are public
 * there (`{MEDIA_PUBLIC_URL}/{S3_PREFIX}{key}`, the bucket's root), else the
 * app's own `/media/{id}/{variant}`.
 */
export class MediaLinks {
  constructor(
    private readonly urls: InstanceUrls,
    private readonly publicUrl: string | undefined,
    private readonly prefix: string,
  ) {}

  of(
    media: { id: string; storageKey: string | null; remoteUrl: string | null },
    variant: MediaVariant,
  ): string {
    if (media.remoteUrl) return media.remoteUrl;
    if (this.publicUrl && media.storageKey) {
      return `${this.publicUrl}/${this.prefix}${variantKey(media.storageKey, variant)}`;
    }
    return this.urls.media(media.id, variant);
  }
}

/** Puts, serves and deletes the files of pictures. */
@Injectable()
export class MediaStorage {
  readonly links: MediaLinks;

  constructor(
    @InjectDisk(MEDIA_DISK) private readonly disk: StorageDisk,
    config: ConfigService<Env, true>,
    urls: InstanceUrls,
  ) {
    const s3 = config.get('MEDIA_STORAGE', { infer: true }) === 's3';
    this.links = new MediaLinks(
      urls,
      config.get('MEDIA_PUBLIC_URL', { infer: true }),
      (s3 && config.get('S3_PREFIX', { infer: true })) || '',
    );
  }

  /** Writes every variant; on a failure, removes what it wrote. */
  async put(storageKey: string, image: ProcessedImage): Promise<void> {
    try {
      await Promise.all(
        MEDIA_VARIANTS.map((variant) =>
          this.disk.put(
            variantKey(storageKey, variant),
            image.variants[variant].data,
            { contentType: STORED_TYPE, cacheControl: IMMUTABLE },
          ),
        ),
      );
    } catch (error) {
      await this.delete([storageKey]).catch(() => undefined);
      throw error;
    }
  }

  /** Deletes every variant of these pictures. Missing files are fine. */
  delete(storageKeys: readonly string[]): Promise<void> {
    return this.disk.delete(
      storageKeys.flatMap((key) =>
        MEDIA_VARIANTS.map((variant) => variantKey(key, variant)),
      ),
    );
  }

  /** Streams a variant as the response, cacheable for good, shown inline. */
  serve(
    storageKey: string,
    variant: MediaVariant,
    req: unknown,
    res: unknown,
  ): Promise<StreamableFile | undefined> {
    return serveFile(this.disk, variantKey(storageKey, variant), {
      req,
      res,
      disposition: 'inline',
      cacheControl: IMMUTABLE,
    });
  }
}
