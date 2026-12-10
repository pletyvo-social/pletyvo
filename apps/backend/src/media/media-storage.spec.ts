import type { ConfigService } from '@nestjs/config';
import { LocalDisk, S3Disk } from '@nestjs/storage';
import type { Env } from '../config/env.schema.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { createMediaDisk, MediaLinks, variantKey } from './media-storage.js';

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
const stored = { id, storageKey: id, remoteUrl: null };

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

describe('MediaLinks', () => {
  it('links to the app’s own route without a public URL', () => {
    const links = new MediaLinks(urls, undefined, '');
    expect(links.of(stored, 'full')).toBe(
      `https://pletyvo.example/media/${id}/full`,
    );
  });

  it('links to the public copy under MEDIA_PUBLIC_URL, prefix included', () => {
    const links = new MediaLinks(
      urls,
      'https://media.pletyvo.example',
      'media/',
    );
    expect(links.of(stored, 'small')).toBe(
      `https://media.pletyvo.example/media/${variantKey(id, 'small')}`,
    );
    expect(variantKey(id, 'small')).toBe(`${id}/small.webp`);
  });

  it('keeps a remote picture where it is', () => {
    const links = new MediaLinks(urls, 'https://media.pletyvo.example', '');
    expect(
      links.of(
        { id, storageKey: null, remoteUrl: 'https://other.example/a.webp' },
        'full',
      ),
    ).toBe('https://other.example/a.webp');
  });
});
