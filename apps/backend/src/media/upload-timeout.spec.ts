import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { allowLongUploads } from './upload-timeout.js';

const MINUTE = 60_000;

const timeout = (MEDIA_STORAGE: string, VIDEO_MAX_MB: number) => {
  const server = { requestTimeout: 5 * MINUTE };
  allowLongUploads(server, {
    get: (key: string) => ({ MEDIA_STORAGE, VIDEO_MAX_MB })[key],
  } as unknown as ConfigService<Env, true>);
  return server.requestTimeout;
};

describe('allowLongUploads', () => {
  it('gives the largest video time to arrive on a slow connection', () => {
    // 100 MB at 2 Mbit/s take 7 minutes, at 512 kbit/s under 27.
    expect(timeout('local', 100)).toBeGreaterThan(26 * MINUTE);
    expect(timeout('local', 100)).toBeLessThan(27 * MINUTE);
  });

  it('never makes it shorter, and leaves it with S3', () => {
    expect(timeout('local', 1)).toBe(5 * MINUTE);
    expect(timeout('s3', 5120)).toBe(5 * MINUTE);
  });
});
