import { Inject, Injectable } from '@nestjs/common';
import { validatePublicUrl } from '@fedify/fedify';
import type { Actor } from '../actors/actor.entity.js';
import { MAX_UPLOAD_BYTES } from '../media/media-options.js';
import { MediaService } from '../media/media.service.js';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
} from './federation.service.js';
import { type Budget, LATER } from './relay-budget.js';

/** How long a picture of another server may take to come. */
const PICTURE_TIMEOUT_MS = 10_000;

/** Pictures of other servers, copied here for people here. */
@Injectable()
export class RemotePictures {
  constructor(
    private readonly media: MediaService,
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
    kind: 'avatar' | 'cover' | 'post_image',
    budget: Budget,
  ): Promise<string | null | typeof LATER> {
    if (budget.spent()) return LATER;
    let url: URL;
    try {
      url = new URL(picture.url);
      if (url.protocol !== 'https:' && !this.settings.allowInsecure)
        return null;
      if (!this.settings.allowPrivateAddress) await validatePublicUrl(url.href);
    } catch {
      return null;
    }
    const chunks: Uint8Array[] = [];
    try {
      const response = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(
          Math.min(PICTURE_TIMEOUT_MS, budget.left()),
        ),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        const forNow =
          response.status === 408 ||
          response.status === 429 ||
          response.status >= 500;
        return forNow ? LATER : null;
      }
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
}
