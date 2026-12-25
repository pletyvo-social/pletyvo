import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  InjectDisk,
  LocalDisk,
  S3Disk,
  serveFile,
  type StorageDisk,
  type StorageSignedUrlOptions,
} from '@nestjs/storage';
import type { StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import type { Env } from '../config/env.schema.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import {
  type MediaKind,
  MEDIA_VARIANTS,
  type MediaVariant,
  STORED_TYPE,
  STORED_VIDEO_TYPE,
} from './media-options.js';
import type { ProcessedImage } from './image-processing.js';

export const MEDIA_DISK = 'media';

/** A variant's file never changes: a new picture gets a new key. */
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
export function createMediaDisk(
  env: MediaEnv,
  /** How a local disk signs upload links, which the app itself answers (UploadsController). */
  signedUrls?: StorageSignedUrlOptions,
): StorageDisk {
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
  return new LocalDisk({ root: resolve(env.MEDIA_DIR), signedUrls });
}

/** The folder of each kind's files, like Mastodon's `accounts/avatars`. */
const KIND_FOLDERS = {
  avatar: 'avatars',
  cover: 'covers',
  post_image: 'post_images',
  sticker: 'stickers',
  post_video: 'post_videos',
} as const satisfies Record<MediaKind, string>;

/** Random bytes in a file name: 64 bits, as Mastodon's. */
const TOKEN_BYTES = 8;

/**
 * Where a new picture's files go, laid out as Mastodon lays out its own:
 * `{kind}/{id in folders of three}/{token}`, and each variant at
 * `{kind}/{id ...}/{variant}/{token}.webp` (`variantKey`). The token is
 * random, so a picture's id (the API shows it) or a guess from the
 * time-ordered ids around it leads nowhere: only a link does. The id
 * folders keep each folder of a local disk small.
 *
 * `0193...-...` → `post_images/019/39e/.../01/9f2c4e6a8b0d1f3e`
 */
export function newStorageKey(id: string, kind: MediaKind): string {
  const partition = id
    .replaceAll('-', '')
    .match(/.{1,3}/g)!
    .join('/');
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  return `${KIND_FOLDERS[kind]}/${partition}/${token}`;
}

/** A variant's file: `{kind}/{id ...}/{variant}/{token}.webp`. */
export function variantKey(storageKey: string, variant: MediaVariant): string {
  const slash = storageKey.lastIndexOf('/');
  return `${storageKey.slice(0, slash)}/${variant}/${storageKey.slice(slash + 1)}.webp`;
}

/** A video's own file, beside its poster's variants: `post_videos/{id ...}/video/{token}.mp4`. */
export function videoKey(storageKey: string): string {
  const slash = storageKey.lastIndexOf('/');
  return `${storageKey.slice(0, slash)}/video/${storageKey.slice(slash + 1)}.mp4`;
}

const isVideo = (storageKey: string) =>
  storageKey.startsWith(`${KIND_FOLDERS.post_video}/`);

/** A video's key as a link carries it: only what `videoKey` makes. */
export const videoKeySchema = z
  .string()
  .regex(
    new RegExp(
      `^${KIND_FOLDERS.post_video}/(?:[0-9a-f]{3}/){10}[0-9a-f]{2}` +
        `/video/[0-9a-f]{${TOKEN_BYTES * 2}}\\.mp4$`,
    ),
    'Not a video file',
  );

/** A variant's key as a link carries it: only what `variantKey` makes. */
export const variantKeySchema = z
  .string()
  .regex(
    new RegExp(
      `^(${Object.values(KIND_FOLDERS).join('|')})` +
        '/(?:[0-9a-f]{3}/){10}[0-9a-f]{2}' +
        `/(${MEDIA_VARIANTS.join('|')})` +
        `/[0-9a-f]{${TOKEN_BYTES * 2}}\\.webp$`,
    ),
    'Not a media file',
  );

/**
 * Builds links to pictures: under MEDIA_PUBLIC_URL when the files are public
 * there (`{MEDIA_PUBLIC_URL}/{S3_PREFIX}{key}`, the bucket's root), else the
 * app's own `/media/{key}`.
 */
export class MediaLinks {
  constructor(
    private readonly urls: InstanceUrls,
    private readonly publicUrl: string | undefined,
    private readonly prefix: string,
  ) {}

  of(
    media: { storageKey: string | null; remoteUrl: string | null },
    variant: MediaVariant,
  ): string {
    if (media.remoteUrl || !media.storageKey) return media.remoteUrl!;
    return this.to(variantKey(media.storageKey, variant));
  }

  /** The video's own file; `of()` links its poster. */
  video(storageKey: string): string {
    return this.to(videoKey(storageKey));
  }

  private to(key: string): string {
    return this.publicUrl
      ? `${this.publicUrl}/${this.prefix}${key}`
      : this.urls.media(key);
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

  /**
   * Writes every variant; on a failure, removes what it wrote, once every
   * write has ended (one still running would land after the removal).
   */
  async put(storageKey: string, image: ProcessedImage): Promise<void> {
    const writes = await Promise.allSettled(
      MEDIA_VARIANTS.map((variant) =>
        this.disk.put(
          variantKey(storageKey, variant),
          image.variants[variant].data,
          { contentType: STORED_TYPE, cacheControl: IMMUTABLE },
        ),
      ),
    );
    const failed = writes.find((write) => write.status === 'rejected');
    if (!failed) return;
    await this.delete([storageKey]).catch(() => undefined);
    throw failed.reason;
  }

  /** Writes a video, from the file at `path`, and its poster; all of it or nothing. */
  async putVideo(
    storageKey: string,
    path: string,
    size: number,
    poster: ProcessedImage,
  ): Promise<void> {
    try {
      await this.disk.put(videoKey(storageKey), createReadStream(path), {
        contentType: STORED_VIDEO_TYPE,
        cacheControl: IMMUTABLE,
        contentLength: size,
      });
      await this.put(storageKey, poster);
    } catch (error) {
      await this.delete([storageKey]).catch(() => undefined);
      throw error;
    }
  }

  /** Deletes every file of these pictures and videos. Missing files are fine. */
  delete(storageKeys: readonly string[]): Promise<void> {
    return this.disk.delete(
      storageKeys.flatMap((key) => [
        ...MEDIA_VARIANTS.map((variant) => variantKey(key, variant)),
        ...(isVideo(key) ? [videoKey(key)] : []),
      ]),
    );
  }

  /**
   * Streams a variant's file (a key `variantKeySchema` let through) as the
   * response, cacheable for good, shown inline. A missing one is a 404.
   */
  serve(
    key: string,
    req: unknown,
    res: unknown,
  ): Promise<StreamableFile | undefined> {
    return serveFile(this.disk, key, {
      req,
      res,
      disposition: 'inline',
      cacheControl: IMMUTABLE,
    });
  }
}
