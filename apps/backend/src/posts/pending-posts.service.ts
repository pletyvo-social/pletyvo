import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, Repository } from 'typeorm';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import { newId } from '../common/ids.js';
import { MediaService } from '../media/media.service.js';
import { isVideoPath } from '../media/uploads.schemas.js';
import { UploadsService } from '../media/uploads.service.js';
import { VideoProcessor } from '../media/video-processor.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import { activeAccountWhere } from '../users/account-state.js';
import { User } from '../users/user.entity.js';
import { MAX_ATTEMPTS, PendingPostsJobs } from './pending-posts.jobs.js';
import { type PendingFile, PendingPost } from './pending-post.entity.js';
import {
  PENDING_POST_EVENTS,
  type PendingPostFailedEvent,
} from './post.events.js';
import type { PendingPostInput } from './post.schemas.js';
import type { PendingPostView } from './post.views.js';
import { PendingPostGone, PostsService } from './posts.service.js';
import { PublishedDrafts } from './published-drafts.js';

/** Posts one person may have waiting at once. */
export const MAX_PENDING_POSTS = 10;

/** A pending post older than this and still there is queued again, if its job was lost. */
const REQUEUE_AFTER_MS = 2 * 60 * 1000;
const REQUEUE_BATCH = 500;

/** Refusals that pass: another server busy, or that couldn't fetch a file in time. */
const PASSING: readonly string[] = [
  'PICTURES_UNAVAILABLE',
  'TOO_MANY_REQUESTS',
];

/** What is shown of a pending post. */
type Shown = Pick<PendingPost, 'id' | 'wall' | 'input' | 'files' | 'createdAt'>;

const notFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'POST_NOT_FOUND',
    'errors.posts.notFound',
  );

const sentAlready = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'POST_ALREADY_SENT',
    'errors.posts.alreadySent',
  );

/** Whether a failure is about the post itself, so trying again changes nothing. */
const isFinal = (error: unknown): error is AppException =>
  error instanceof AppException &&
  error.getStatus() < 500 &&
  !PASSING.includes(error.errorCode);

/**
 * Posts with photos or videos the browser uploaded straight to the storage
 * (UploadsService): kept until the worker has checked and converted every
 * file, then published as any post, or, when one can't be taken, deleted,
 * and their author told (`PENDING_POST_EVENTS.failed`).
 */
@Injectable()
export class PendingPosts {
  private readonly logger = new Logger(PendingPosts.name);

  constructor(
    @InjectRepository(PendingPost)
    private readonly pending: Repository<PendingPost>,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly published: PublishedDrafts,
    private readonly posts: PostsService,
    private readonly profiles: ProfilesService,
    private readonly media: MediaService,
    private readonly uploads: UploadsService,
    private readonly videos: VideoProcessor,
    private readonly jobs: PendingPostsJobs,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
    private readonly clock: Clock,
  ) {}

  /**
   * Takes a post whose files are uploaded, and has them processed. Whether
   * the person may write there is checked now, so they hear of it at once,
   * and again when it is published. The same draft sent again is answered
   * as it is, or was, when it is published by now.
   */
  async create(
    user: User,
    wallName: string,
    { uploads, draftId = newId(), ...input }: PendingPostInput,
  ): Promise<PendingPostView> {
    const before = await this.pending.findOneBy({ userId: user.id, draftId });
    if (before) return this.viewOne(before, user);
    // Looked for after the pending one: it goes from there to here.
    const done = await this.published.find(user.id, draftId);
    if (done) return this.viewOne({ ...done, input, files: uploads }, user);
    const paths = uploads.map(({ path }) => path);
    const wall = await this.posts.writableWall(user, wallName, {
      videos: paths.some(isVideoPath),
    });
    await this.uploads.check(user, paths);
    const waiting = await this.pending.findBy({ userId: user.id });
    if (waiting.length >= MAX_PENDING_POSTS)
      throw new AppException(
        HttpStatus.CONFLICT,
        'TOO_MANY_PENDING_POSTS',
        'errors.posts.tooManyPending',
        { max: MAX_PENDING_POSTS },
      );
    // Each upload goes into one post: its file goes once that is done.
    if (waiting.some((post) => post.files.some((f) => paths.includes(f.path))))
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'INVALID_MEDIA',
        'errors.media.uploadMissing',
      );
    await this.pending
      .createQueryBuilder()
      .insert()
      .values({
        id: newId(),
        userId: user.id,
        draftId,
        wall,
        input,
        files: uploads,
        createdAt: new Date(this.clock.now()),
      })
      .orIgnore()
      .execute();
    const row = await this.pending.findOneByOrFail({
      userId: user.id,
      draftId,
    });
    this.activity.record('pending_post.created', {
      userId: user.id,
      actorId: user.actorId,
      pendingPostId: row.id,
    });
    await this.jobs.add(row);
    return this.viewOne(row, user);
  }

  /** The person's own, newest first. */
  async list(user: User): Promise<PendingPostView[]> {
    return this.views(
      await this.pending.find({
        where: { userId: user.id },
        order: { id: 'DESC' },
      }),
      user,
    );
  }

  /** Takes a pending post back: it isn't published. A 409 once another server may have it. */
  async cancel(user: User, id: string): Promise<void> {
    const row = await this.pending.findOneBy({ id, userId: user.id });
    const { affected } = await this.pending.delete({
      id,
      userId: user.id,
      sentAt: IsNull(),
    });
    if (!row || !affected)
      throw (await this.pending.existsBy({ id, userId: user.id }))
        ? sentAlready()
        : notFound();
    this.activity.record('pending_post.cancelled', {
      userId: user.id,
      actorId: user.actorId,
      pendingPostId: id,
    });
    await this.uploads.discard(row.files.map(({ path }) => path));
  }

  /**
   * Processes the files of a pending post and publishes it; or, when that
   * can't be done, tells its author and deletes it. Throws what may pass,
   * to be tried again. What is done already isn't done twice: a processed
   * file is remembered on the row, and the row goes with the publishing.
   */
  async process(id: string, stopping: AbortSignal): Promise<void> {
    const row = await this.started(id);
    // Taken back, or published by a try whose end was never recorded.
    if (!row) return;
    const [user] = await this.users.find({
      where: activeAccountWhere(new Date(this.clock.now()), { id: row.userId }),
      take: 1,
    });
    // Blocked or banned since: nothing of theirs is published.
    if (!user) return this.remove(row);
    try {
      if (row.attempts > MAX_ATTEMPTS)
        throw new Error('The worker ended each time it worked on this');
      const mediaIds: string[] = [];
      for (const [index, file] of row.files.entries()) {
        const mediaId =
          file.mediaId ?? (await this.processFile(user, file, stopping));
        if (!file.mediaId && !(await this.remember(id, index, mediaId))) return;
        mediaIds.push(mediaId);
      }
      stopping.throwIfAborted();
      await this.posts.createOnWall(
        user,
        row.wall,
        { ...row.input, mediaIds, draftId: row.id },
        { pendingId: id },
      );
    } catch (error) {
      // Taken back, or its draft is published already.
      if (error instanceof PendingPostGone) return this.remove(row);
      if (stopping.aborted) {
        // Not the post's fault: this try doesn't count.
        await this.pending.decrement({ id }, 'attempts', 1);
        throw error;
      }
      if (!isFinal(error) && row.attempts < MAX_ATTEMPTS) throw error;
      return this.fail(row, user, error);
    }
    await this.remove(row);
  }

  /**
   * Every five minutes, queues those still waiting: a job lost with Redis,
   * or never queued while it was down. One queued already stays as it is.
   */
  @Cron('*/5 * * * *', { name: 'pending-posts-requeue' })
  async requeue(): Promise<void> {
    const rows = await this.pending.find({
      where: {
        createdAt: LessThan(new Date(this.clock.now() - REQUEUE_AFTER_MS)),
      },
      order: { createdAt: 'ASC' },
      take: REQUEUE_BATCH,
    });
    for (const row of rows) await this.jobs.add(row);
  }

  /** The row, with this try counted; null when it is gone. */
  private async started(id: string): Promise<PendingPost | null> {
    const { affected } = await this.pending.increment({ id }, 'attempts', 1);
    return affected ? this.pending.findOneBy({ id }) : null;
  }

  /** Checks and converts one upload, and stores what comes of it; the media's id. */
  private processFile(
    user: User,
    { path, altText }: PendingFile,
    signal: AbortSignal,
  ): Promise<string> {
    return this.videos.inWorkDir(async (dir) => {
      const original = join(dir, 'original');
      await this.uploads.download(path, original, signal);
      return isVideoPath(path)
        ? this.media.storeVideo(
            user.actorId,
            await this.videos.process(original, dir, signal),
            altText,
          )
        : this.media.store(
            user.actorId,
            await readFile(original),
            'post_image',
            altText,
          );
    });
  }

  /** Records what a file became; false when the post was taken back meanwhile. */
  private async remember(
    id: string,
    index: number,
    mediaId: string,
  ): Promise<boolean> {
    const { affected } = await this.pending
      .createQueryBuilder()
      .update()
      .set({
        files: () =>
          `jsonb_set(files, ARRAY[:index, 'mediaId'], to_jsonb(CAST(:mediaId AS text)))`,
      })
      .setParameters({ index: String(index), mediaId })
      .where({ id })
      .execute();
    return !!affected;
  }

  private async fail(
    row: PendingPost,
    user: User,
    error: unknown,
  ): Promise<void> {
    this.logger.warn(
      `Pending post ${row.id} can't be published: ${error instanceof Error ? error.message : String(error)}`,
    );
    // Told first: should that fail, or this end here, the post stays and the
    // next try tells it again, which is still told once (its source key).
    await this.events.emitAsync(PENDING_POST_EVENTS.failed, {
      pendingId: row.id,
      actorId: user.actorId,
      text: row.input.content,
      failure: isFinal(error) ? error.errorCode : 'PROCESSING_FAILED',
    } satisfies PendingPostFailedEvent);
    this.activity.record('pending_post.failed', {
      userId: user.id,
      actorId: user.actorId,
      pendingPostId: row.id,
    });
    await this.remove(row);
  }

  /** Done with: the row, if it is still there, and the uploads. */
  private async remove(row: PendingPost): Promise<void> {
    await this.pending.delete({ id: row.id });
    await this.uploads.discard(row.files.map(({ path }) => path));
  }

  private async viewOne(row: Shown, user: User): Promise<PendingPostView> {
    return (await this.views([row], user))[0];
  }

  private async views(rows: Shown[], user: User): Promise<PendingPostView[]> {
    const authorOf = (row: Shown) => row.input.as ?? user.actorId;
    const authors = await this.profiles.summaries([
      ...new Set([user.actorId, ...rows.map(authorOf)]),
    ]);
    return rows.map((row) => ({
      id: row.id,
      wall: row.wall,
      author: (authors.get(authorOf(row)) ?? authors.get(user.actorId))!,
      text: row.input.content,
      visibility: row.input.visibility,
      photos: row.files.filter(({ path }) => !isVideoPath(path)).length,
      videos: row.files.filter(({ path }) => isVideoPath(path)).length,
      createdAt: row.createdAt,
    }));
  }
}
