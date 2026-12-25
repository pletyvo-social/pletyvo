import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  InjectDisk,
  receiveSignedUpload,
  StorageFileNotFoundError,
  type StorageDisk,
} from '@nestjs/storage';
import { AppException } from '../common/app.exception.js';
import type { Env } from '../config/env.schema.js';
import type { User } from '../users/user.entity.js';
import { MAX_UPLOAD_BYTES } from './media-options.js';
import { MEDIA_DISK } from './media-storage.js';
import {
  isVideoPath,
  TO_PROCESS,
  UPLOAD_EXTENSIONS,
  type UploadRequest,
  type UploadType,
} from './uploads.schemas.js';
import type { UploadLink } from './uploads.views.js';

/** Where the app itself takes uploads, under `/api/v1`, when files are on a local disk. */
export const UPLOAD_FILE_PATH = '/uploads/file';

/** How long an upload may take to start. */
const LINK_TTL = '15m';

/** Random bytes in an upload's name: 128 bits. */
const NAME_BYTES = 16;

const tooLarge = (max: number) =>
  new AppException(
    HttpStatus.PAYLOAD_TOO_LARGE,
    'PAYLOAD_TOO_LARGE',
    'errors.media.fileTooLarge',
    { max: max / 1024 / 1024 },
  );

const missing = () =>
  new AppException(
    HttpStatus.BAD_REQUEST,
    'INVALID_MEDIA',
    'errors.media.uploadMissing',
  );

/**
 * Photos and videos of new posts, uploaded by the browser straight to the
 * storage: S3 through a presigned link, or a local disk through a link the
 * app signs and answers itself. They land in `to_process/{who}/{random}` as
 * they come, unchecked, until the worker processes them (PendingPosts).
 */
@Injectable()
export class UploadsService {
  private readonly logger = new Logger(UploadsService.name);
  readonly maxVideoBytes: number;

  constructor(
    @InjectDisk(MEDIA_DISK) private readonly disk: StorageDisk,
    config: ConfigService<Env, true>,
  ) {
    this.maxVideoBytes =
      config.get('VIDEO_MAX_MB', { infer: true }) * 1024 * 1024;
  }

  /**
   * A link to upload one file with: for that type and that many bytes
   * exactly, to a new name of the person's own.
   */
  async link(user: User, { type, size }: UploadRequest): Promise<UploadLink> {
    const path = `${TO_PROCESS}/${user.actorId}/${randomBytes(NAME_BYTES).toString('hex')}.${UPLOAD_EXTENSIONS[type]}`;
    const max = this.maxBytes(path);
    if (size > max) throw tooLarge(max);
    const { url, headers, expiresAt } = await this.disk.signedUpload(path, {
      contentType: type satisfies UploadType,
      contentLength: size,
      expiresIn: LINK_TTL,
    });
    // The browser sets this one itself, and lets no script do it.
    const { 'content-length': _, ...sent } = headers;
    return { path, url, headers: sent, expiresAt };
  }

  /** Takes a file sent to a link the app signed (a local disk). */
  async receive(req: unknown, res: unknown): Promise<void> {
    await receiveSignedUpload(this.disk, {
      req,
      res,
      maxSize: this.maxVideoBytes,
    });
  }

  /** Checks that each upload is there, whole, and the person's; a 400 otherwise. */
  async check(user: User, paths: readonly string[]): Promise<void> {
    await Promise.all(
      paths.map(async (path) => {
        if (!path.startsWith(`${TO_PROCESS}/${user.actorId}/`)) throw missing();
        await this.sizeOf(path);
      }),
    );
  }

  /** Copies an upload to the file `to`; one gone or too large is an AppException. */
  async download(path: string, to: string, signal: AbortSignal): Promise<void> {
    await this.sizeOf(path);
    const { body } = await this.disk.get(path, { signal });
    await pipeline(body, createWriteStream(to), { signal });
  }

  /** Deletes uploads done with. Never throws: what stays is linked from nowhere. */
  async discard(paths: readonly string[]): Promise<void> {
    if (paths.length === 0) return;
    try {
      await this.disk.delete([...paths]);
    } catch (error) {
      this.logger.error(
        'Deleting processed uploads failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** The uploads last written before `cutoff`, a page at a time. */
  async *writtenBefore(cutoff: Date): AsyncGenerator<string[]> {
    let cursor: string | undefined;
    do {
      const page = await this.disk.list({ prefix: `${TO_PROCESS}/`, cursor });
      const old = page.entries.filter(
        ({ lastModified }) => lastModified < cutoff,
      );
      if (old.length > 0) yield old.map(({ key }) => key);
      cursor = page.cursor;
    } while (cursor);
  }

  private maxBytes(path: string): number {
    return isVideoPath(path) ? this.maxVideoBytes : MAX_UPLOAD_BYTES;
  }

  private async sizeOf(path: string): Promise<void> {
    const max = this.maxBytes(path);
    let size: number;
    try {
      ({ size } = await this.disk.stat(path));
    } catch (error) {
      if (error instanceof StorageFileNotFoundError) throw missing();
      throw error;
    }
    if (size > max) throw tooLarge(max);
  }
}
