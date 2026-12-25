import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable } from '@nestjs/common';
import { validatePublicUrl } from '@fedify/fedify';
import { AppException } from '../common/app.exception.js';
import type { Actor } from '../actors/actor.entity.js';
import { type PictureKind, MAX_UPLOAD_BYTES } from '../media/media-options.js';
import { MediaService } from '../media/media.service.js';
import { UploadsService } from '../media/uploads.service.js';
import { VideoProcessor } from '../media/video-processor.js';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
} from './federation.service.js';
import { type Budget, LATER } from './relay-budget.js';

/** How long a picture of another server may take to come. */
const PICTURE_TIMEOUT_MS = 10_000;

/** How long a video of another server may take to come. */
const VIDEO_TIMEOUT_MS = 4 * 60_000;

/** Pictures and videos of other servers, copied here for people here. */
@Injectable()
export class RemotePictures {
  constructor(
    private readonly media: MediaService,
    private readonly videos: VideoProcessor,
    private readonly uploads: UploadsService,
    @Inject(FEDERATION_SETTINGS) private readonly settings: FederationSettings,
  ) {}

  /**
   * A copy here of a picture of another server (its id), as `owner`'s, so
   * the browser never asks there: fetched with the care federation takes
   * (https unless allowed, no private address unless allowed, no redirect,
   * within the upload limit and a time limit), then processed as an upload.
   * LATER when it may still come (silence, a server error, too many
   * requests, the time spent); null when it can't be had.
   */
  async copy(
    owner: Actor,
    picture: { url: string; alt: string | null },
    kind: PictureKind,
    budget: Budget,
  ): Promise<string | null | typeof LATER> {
    if (budget.spent()) return LATER;
    const url = await this.allowed(picture.url);
    if (!url) return null;
    const chunks: Uint8Array[] = [];
    try {
      const response = await this.get(url, PICTURE_TIMEOUT_MS, budget);
      if (!(response instanceof Response)) return response;
      let size = 0;
      for await (const chunk of response.body ?? []) {
        size += chunk.byteLength;
        if (size > MAX_UPLOAD_BYTES) return null;
        chunks.push(chunk);
      }
    } catch {
      return LATER;
    }
    try {
      return await this.media.store(
        owner.id,
        Buffer.concat(chunks),
        kind,
        picture.alt,
      );
    } catch {
      return null;
    }
  }

  /**
   * A copy here of a video of a post of another Pletyvo server, fetched as
   * pictures are but within the limits of videos here. Theirs is stored as
   * ones here are, so it is only repackaged, never converted. It can take
   * minutes: not for a request someone waits for.
   */
  async copyVideo(
    owner: Actor,
    { video, alt }: { video: string; alt: string | null },
    budget: Budget,
  ): Promise<string | null | typeof LATER> {
    if (budget.spent()) return LATER;
    const url = await this.allowed(video);
    if (!url) return null;
    return this.videos.inWorkDir(async (dir) => {
      const original = join(dir, 'original');
      // Repackaged there, it may have grown a little past the same limit.
      const max = this.uploads.maxVideoBytes * 1.1;
      let tooLarge = false;
      try {
        const response = await this.get(url, VIDEO_TIMEOUT_MS, budget);
        if (!(response instanceof Response)) return response;
        if (
          !response.body ||
          Number(response.headers.get('content-length')) > max
        ) {
          await response.body?.cancel();
          return null;
        }
        let size = 0;
        await pipeline(
          response.body as AsyncIterable<Uint8Array>,
          async function* (chunks: AsyncIterable<Uint8Array>) {
            for await (const chunk of chunks) {
              size += chunk.byteLength;
              tooLarge = size > max;
              if (tooLarge) throw new Error('Too large');
              yield chunk;
            }
          },
          createWriteStream(original),
        );
      } catch {
        return tooLarge ? null : LATER;
      }
      try {
        const signal = AbortSignal.timeout(VIDEO_TIMEOUT_MS);
        const made = await this.videos.process(original, dir, signal, {
          repackageOnly: true,
        });
        return await this.media.storeVideo(owner.id, made, alt);
      } catch (error) {
        return error instanceof AppException ? null : LATER;
      }
    });
  }

  /** The address, if federation may ask there; null otherwise. */
  private async allowed(address: string): Promise<URL | null> {
    try {
      const url = new URL(address);
      if (url.protocol !== 'https:' && !this.settings.allowInsecure)
        return null;
      if (!this.settings.allowPrivateAddress) await validatePublicUrl(url.href);
      return url;
    } catch {
      return null;
    }
  }

  /** The answer, when it is a 200; LATER when one may still come, null when not. */
  private async get(
    url: URL,
    timeoutMs: number,
    budget: Budget,
  ): Promise<Response | null | typeof LATER> {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(Math.min(timeoutMs, budget.left())),
    });
    if (response.status === 200) return response;
    await response.body?.cancel();
    const forNow =
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500;
    return forNow ? LATER : null;
  }
}
