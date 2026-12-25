import {
  HttpStatus,
  Injectable,
  NotFoundException,
  type StreamableFile,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, In, Repository } from 'typeorm';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import { newId } from '../common/ids.js';
import type { User } from '../users/user.entity.js';
import { processImage } from './image-processing.js';
import {
  type MediaKind,
  STORED_TYPE,
  STORED_VIDEO_TYPE,
} from './media-options.js';
import { Media } from './media.entity.js';
import type { UploadInput } from './media.schemas.js';
import { MediaStorage, newStorageKey } from './media-storage.js';
import type { ImageView, MediaView } from './media.views.js';
import type { ProcessedVideo } from './video-processor.js';
import { opaqueKeySchema, OpaqueFiles } from './opaque-files.js';

/** What the upload parser hands over: the bytes, in memory. */
export interface UploadedImage {
  buffer: Buffer;
}

const mediaNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'MEDIA_NOT_FOUND',
    'errors.media.notFound',
  );

@Injectable()
export class MediaService {
  constructor(
    @InjectRepository(Media) private readonly media: Repository<Media>,
    private readonly storage: MediaStorage,
    private readonly opaque: OpaqueFiles,
    private readonly activity: ActivityLog,
    private readonly clock: Clock,
  ) {}

  /**
   * Processes the upload (`processImage`: type from the bytes, metadata
   * stripped, variants as WebP), stores its files, then records it. It is
   * the user's to attach for a day; unattached, the cleanup deletes it.
   */
  async upload(
    user: User,
    file: UploadedImage | undefined,
    input: UploadInput,
  ): Promise<MediaView> {
    if (!file) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'FILE_REQUIRED',
        'errors.media.fileRequired',
      );
    }
    const id = await this.store(
      user.actorId,
      file.buffer,
      input.kind,
      input.altText ?? null,
    );
    this.activity.record('media.uploaded', {
      userId: user.id,
      actorId: user.actorId,
      mediaId: id,
    });
    return this.view(await this.media.findOneByOrFail({ id }));
  }

  /**
   * Processes the bytes of a picture (`processImage`: type from the bytes,
   * metadata stripped, variants as WebP), stores its files, then records it
   * as `ownerActorId`'s; its id. Unattached, the cleanup deletes it after a
   * day. Throws for what isn't a picture it takes.
   */
  async store(
    ownerActorId: string,
    bytes: Buffer,
    kind: UploadInput['kind'],
    altText: string | null,
  ): Promise<string> {
    const image = await processImage(bytes, kind);
    const id = newId();
    const storageKey = newStorageKey(id, kind);
    const full = image.variants.full;
    await this.storage.put(storageKey, image);
    try {
      await this.media.insert(
        this.media.create({
          id,
          ownerActorId,
          kind,
          mime: STORED_TYPE,
          width: full.width,
          height: full.height,
          size: full.data.length,
          blurhash: image.blurhash,
          altText,
          storageKey,
          remoteUrl: null,
          // The cleanup counts the day from here, on the same clock.
          createdAt: new Date(this.clock.now()),
        }),
      );
    } catch (error) {
      await this.storage.delete([storageKey]).catch(() => undefined);
      throw error;
    }
    return id;
  }

  /**
   * Stores a video `VideoProcessor` made, with its poster, and records it as
   * `ownerActorId`'s; its id. Unattached, it goes as pictures do.
   */
  async storeVideo(
    ownerActorId: string,
    video: ProcessedVideo,
    altText: string | null,
  ): Promise<string> {
    const id = newId();
    const storageKey = newStorageKey(id, 'post_video');
    const { width, height } = video.poster.variants.full;
    await this.storage.putVideo(
      storageKey,
      video.path,
      video.size,
      video.poster,
    );
    try {
      await this.media.insert(
        this.media.create({
          id,
          ownerActorId,
          kind: 'post_video',
          mime: STORED_VIDEO_TYPE,
          width,
          height,
          size: video.size,
          durationMs: video.durationMs,
          blurhash: video.poster.blurhash,
          altText,
          storageKey,
          remoteUrl: null,
          createdAt: new Date(this.clock.now()),
        }),
      );
    } catch (error) {
      await this.storage.delete([storageKey]).catch(() => undefined);
      throw error;
    }
    return id;
  }

  /**
   * Checks, inside the caller's transaction, that every id is a stored
   * picture (or video) of `kind`, or of one of several, that `ownerActorId`
   * uploaded, and locks them (FOR SHARE) until it commits, so the cleanup
   * can't delete one being attached. Anything else is a 400 INVALID_MEDIA.
   *
   * `exclusive` locks them FOR NO KEY UPDATE instead, which waits for every
   * other transaction that claimed one of them, and makes those wait: so a
   * check that runs after it sees what they attached. Locked in id order,
   * so two claims of the same pictures can't deadlock.
   */
  async claim(
    manager: EntityManager,
    ownerActorId: string,
    ids: readonly string[],
    kind: MediaKind | readonly MediaKind[],
    { exclusive = false }: { exclusive?: boolean } = {},
  ): Promise<void> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    const found = await manager
      .createQueryBuilder(Media, 'media')
      .select('media.id')
      .where('media.id IN (:...ids)', { ids: unique })
      .andWhere('media.ownerActorId = :owner', { owner: ownerActorId })
      .andWhere('media.kind IN (:...kinds)', { kinds: [kind].flat() })
      .andWhere('media.storageKey IS NOT NULL')
      .orderBy('media.id')
      .setLock(exclusive ? 'for_no_key_update' : 'pessimistic_read')
      .getMany();
    if (found.length !== unique.length) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'INVALID_MEDIA',
        'errors.media.invalidMedia',
      );
    }
  }

  /** The pictures with these ids, by id; unknown ids are left out. */
  async images(
    ids: readonly (string | null)[],
  ): Promise<Map<string, ImageView>> {
    const unique = [...new Set(ids.filter((id): id is string => !!id))];
    if (unique.length === 0) return new Map();
    const rows = await this.media.findBy({ id: In(unique) });
    return new Map(rows.map((row) => [row.id, this.image(row)]));
  }

  /**
   * Streams the file at `key` (`fileKeyParamSchema`), as a web server over
   * the storage would: whoever has the link gets the file, and nobody finds
   * one without it. A picture is shown; an encrypted file of a message is
   * bytes to save.
   */
  async file(
    key: string,
    req: unknown,
    res: unknown,
  ): Promise<StreamableFile | undefined> {
    try {
      return opaqueKeySchema.safeParse(key).success
        ? await this.opaque.serve(key, req, res)
        : await this.storage.serve(key, req, res);
    } catch (error) {
      if (error instanceof NotFoundException) throw mediaNotFound();
      throw error;
    }
  }

  private image(row: Media): ImageView {
    return {
      id: row.id,
      url: this.storage.links.of(row, 'full'),
      smallUrl: this.storage.links.of(row, 'small'),
      width: row.width,
      height: row.height,
      blurhash: row.blurhash,
      altText: row.altText,
      ...(row.storageKey &&
        row.durationMs !== null && {
          video: {
            url: this.storage.links.video(row.storageKey),
            duration: row.durationMs / 1000,
            size: row.size,
          },
        }),
    };
  }

  private view(row: Media): MediaView {
    return {
      ...this.image(row),
      kind: row.kind as MediaView['kind'],
      mime: row.mime,
      size: row.size,
      createdAt: row.createdAt,
    };
  }
}
