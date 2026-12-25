import type { Server } from 'node:http';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';

/** The slowest connection a whole video still comes through on: 512 kbit/s, in bytes. */
const SLOWEST_BYTES_PER_SECOND = 64 * 1024;

/**
 * With files on a local disk, videos are uploaded to the app itself
 * (UploadsController). Node ends any request after five minutes, which cuts
 * off a large video on a slow connection: this gives it the time the
 * largest one takes. With S3 no request is that long.
 */
export function allowLongUploads(
  server: Pick<Server, 'requestTimeout'>,
  config: ConfigService<Env, true>,
): void {
  if (config.get('MEDIA_STORAGE', { infer: true }) !== 'local') return;
  const bytes = config.get('VIDEO_MAX_MB', { infer: true }) * 1024 * 1024;
  server.requestTimeout = Math.max(
    server.requestTimeout,
    (bytes / SLOWEST_BYTES_PER_SECOND) * 1000,
  );
}
