import type { ConfigService } from '@nestjs/config';
import { LocalDisk, S3Disk } from '@nestjs/storage';
import type { Env } from '../config/env.schema.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import type { ProcessedImage } from './image-processing.js';
import {
  createMediaDisk,
  MediaLinks,
  MediaStorage,
  newStorageKey,
  variantKey,
  variantKeySchema,
} from './media-storage.js';

const urls = new InstanceUrls({
  get: () => 'https://pletyvo.example',
} as unknown as ConfigService<Env, true>);

const s3 = {
  MEDIA_STORAGE: 's3',
  MEDIA_DIR: './var/media',
  S3_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  S3_REGION: 'auto',
  S3_BUCKET: 'pletyvo-media',
  S3_ACCESS_KEY_ID: 'key',
  S3_SECRET_ACCESS_KEY: 'secret',
  S3_FORCE_PATH_STYLE: false,
  S3_PREFIX: 'media/',
} as const;

const id = '01939e4e-0000-7000-8000-000000000001';

describe('createMediaDisk', () => {
  it('is a local directory by default', () => {
    expect(createMediaDisk({ ...s3, MEDIA_STORAGE: 'local' })).toBeInstanceOf(
      LocalDisk,
    );
  });

  it('is a bucket in any S3-compatible store with MEDIA_STORAGE=s3', () => {
    expect(createMediaDisk(s3)).toBeInstanceOf(S3Disk);
    expect(
      createMediaDisk({
        ...s3,
        S3_ENDPOINT: 'http://localhost:9000',
        S3_REGION: 'us-east-1',
        S3_FORCE_PATH_STYLE: true,
        S3_PREFIX: undefined,
      }),
    ).toBeInstanceOf(S3Disk);
  });
});

describe('newStorageKey', () => {
  it('lays files out as Mastodon does: kind, the id in folders of three, a random token', () => {
    const key = newStorageKey(id, 'post_image');
    expect(key).toMatch(
      /^post_images\/019\/39e\/4e0\/000\/700\/080\/000\/000\/000\/000\/01\/[0-9a-f]{16}$/,
    );
    expect(newStorageKey(id, 'avatar')).toMatch(/^avatars\//);
    expect(newStorageKey(id, 'cover')).toMatch(/^covers\//);
    // Two pictures never share files, even with one id.
    expect(newStorageKey(id, 'post_image')).not.toBe(key);
  });

  it('puts each variant in a folder of its own, under the same name', () => {
    const key = newStorageKey(id, 'avatar');
    const token = key.split('/').pop()!;
    const full = variantKey(key, 'full');
    expect(full).toBe(`${key.slice(0, -token.length)}full/${token}.webp`);
    expect(variantKeySchema.parse(full)).toBe(full);
    expect(variantKeySchema.parse(variantKey(key, 'small'))).toBeTruthy();
  });

  it('lets through only keys it makes', () => {
    const full = variantKey(newStorageKey(id, 'cover'), 'full');
    for (const key of [
      `${id}/full`,
      full.replace('.webp', '.svg'),
      full.replace('/full/', '/original/'),
      full.replace('covers/', 'secrets/'),
      `../${full}`,
      full.replace(/[0-9a-f]{16}\.webp$/, '0123.webp'),
      full.toUpperCase(),
    ]) {
      expect(variantKeySchema.safeParse(key).success).toBe(false);
    }
  });
});

describe('MediaLinks', () => {
  const stored = {
    storageKey: newStorageKey(id, 'post_image'),
    remoteUrl: null,
  };

  it('links to the app’s own route without a public URL', () => {
    const links = new MediaLinks(urls, undefined, '');
    expect(links.of(stored, 'full')).toBe(
      `https://pletyvo.example/media/${variantKey(stored.storageKey, 'full')}`,
    );
  });

  it('links to the public copy under MEDIA_PUBLIC_URL, prefix included', () => {
    const links = new MediaLinks(
      urls,
      'https://media.pletyvo.example',
      'media/',
    );
    expect(links.of(stored, 'small')).toBe(
      `https://media.pletyvo.example/media/${variantKey(stored.storageKey, 'small')}`,
    );
  });

  it('keeps a remote picture where it is', () => {
    const links = new MediaLinks(urls, 'https://media.pletyvo.example', '');
    expect(
      links.of(
        { storageKey: null, remoteUrl: 'https://other.example/a.webp' },
        'full',
      ),
    ).toBe('https://other.example/a.webp');
  });
});

describe('MediaStorage.put', () => {
  it('removes what it wrote only once every write has ended, then fails', async () => {
    const events: string[] = [];
    const failure = new Error('disk full');
    const disk = {
      put: vi.fn(async (key: string) => {
        if (key.includes('/full/')) throw failure;
        await new Promise((resolve) => setTimeout(resolve, 20));
        events.push(`wrote ${key.includes('/small/') ? 'small' : key}`);
      }),
      delete: vi.fn(async () => {
        events.push('deleted');
      }),
    };
    const storage = new MediaStorage(
      disk as unknown as ConstructorParameters<typeof MediaStorage>[0],
      { get: () => 'local' } as unknown as ConfigService<Env, true>,
      urls,
    );
    const image = {
      variants: {
        full: { data: Buffer.from('full') },
        small: { data: Buffer.from('small') },
      },
    } as unknown as ProcessedImage;

    await expect(
      storage.put(newStorageKey(id, 'post_image'), image),
    ).rejects.toBe(failure);
    expect(events).toEqual(['wrote small', 'deleted']);
  });
});
