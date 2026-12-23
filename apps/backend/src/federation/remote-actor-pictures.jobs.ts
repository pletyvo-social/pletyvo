import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import {
  ACTOR_EVENTS,
  type RemoteStoredEvent,
} from '../actors/actor.events.js';
import { RemoteGroup } from '../groups/remote-group.entity.js';
import { ProfileAppearance } from '../profiles/profile-appearance.entity.js';
import type { NotePicture } from './remote-note.js';
import { UnusablePictures } from './unusable-pictures.js';

/** Copies of the pictures of people, groups and posts on other servers, and re-reads of actors' documents. */
export const REMOTE_ACTOR_PICTURES_QUEUE = 'remote-actor-pictures';

/** What a job of the queue does: with a remote actor, or with a post or comment of one (`post`). */
export type RemoteActorJobName = 'pictures' | 'document' | 'post';

/** By reference: the worker reads the actor as it is when the job runs. */
export interface RemoteActorJobData {
  actorId: string;
}

/**
 * The pictures of a post or comment another server sent, for the copies
 * here, and what the post says once it has them (RemoteNote.pictured). They
 * are kept nowhere but here. `revision` is when the stored post was last
 * edited (ms, null: never): edited since, these are not its pictures.
 */
export interface RemotePostPicturesData {
  postId: string;
  revision: number | null;
  pictures: NotePicture[];
  words: { text: string; html: string } | null;
}

export type RemotePicturesJobData = RemoteActorJobData | RemotePostPicturesData;

export type RemoteActorJob =
  | { name: 'pictures'; data: RemoteActorJobData }
  | { name: 'document'; data: RemoteActorJobData }
  | { name: 'post'; data: RemotePostPicturesData };

/**
 * Tried about 30 s, 1, 2, 4 and 8 minutes apart (a server down a while),
 * as pushes are. Gone once done, and once given up on too: a job's id is
 * the actor's, and one kept would keep the next change from being queued.
 */
export const REMOTE_ACTOR_PICTURES_JOB_OPTIONS = {
  attempts: 6,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: true,
  removeOnFail: true,
};

/**
 * Queues the work on remote actors for `RemoteActorPicturesProcessor`:
 * the copy of their pictures when they changed there (heard of on every
 * `ACTOR_EVENTS.remoteStored`), and a read of their document. One job of
 * each kind waits per actor, however often this runs; the worker reads the
 * actor as it is then.
 */
@Injectable()
export class RemoteActorPicturesJobs {
  private readonly logger = new Logger(RemoteActorPicturesJobs.name);

  constructor(
    @InjectQueue(REMOTE_ACTOR_PICTURES_QUEUE)
    private readonly queue: Queue<
      RemotePicturesJobData,
      void,
      RemoteActorJobName
    >,
    @InjectRepository(Actor) private readonly actors: Repository<Actor>,
    private readonly unusable: UnusablePictures,
  ) {}

  /** Copies the actor's pictures here, as its document says them now. */
  async pictures(actorId: string): Promise<void> {
    // Queued once while one waits. BullMQ refuses ':' in ids.
    await this.queue.add(
      'pictures',
      { actorId },
      { jobId: `pictures_${actorId}` },
    );
  }

  /**
   * Copies a stored post's pictures here. Never throws: the post is stored
   * by then, and shows a link to them without the copies.
   */
  async post(data: RemotePostPicturesData): Promise<void> {
    try {
      await this.queue.add('post', data, {
        jobId: `post_${data.postId}_${data.revision ?? 0}`,
      });
    } catch (error) {
      this.logger.error(
        `Queueing the pictures of post ${data.postId} failed`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** Reads the actor's document again, and stores what it says. */
  async document(actorId: string): Promise<void> {
    await this.documents([actorId]);
  }

  /** `document()` for each of `actorIds`, at once. */
  async documents(actorIds: readonly string[]): Promise<void> {
    if (actorIds.length === 0) return;
    await this.queue.addBulk(
      actorIds.map((actorId) => ({
        name: 'document' as const,
        data: { actorId },
        opts: { jobId: `document_${actorId}` },
      })),
    );
  }

  /**
   * Queues the copy of a stored remote actor's pictures when they differ
   * from the copies here: a person's avatar (their cover is their page's
   * business, but for one their document no longer has, whose copy goes),
   * a group's avatar and cover when it has a card here (someone here is in
   * it). Not for pictures that couldn't be had lately (UnusablePictures).
   * Never throws.
   */
  @OnEvent(ACTOR_EVENTS.remoteStored, { async: true })
  async stored({ actorId }: RemoteStoredEvent): Promise<void> {
    try {
      const changed = await this.changed(actorId);
      if (changed.length === 0) return;
      const tried = await Promise.all(
        changed.map(async (url) =>
          url === null ? false : this.unusable.has(actorId, url),
        ),
      );
      if (tried.every(Boolean)) return;
      await this.pictures(actorId);
    } catch (error) {
      this.logger.error(
        `Queueing the pictures of ${actorId} failed`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * Where the remote actor's pictures are now, of those whose copies here
   * came from elsewhere (null: it has none any more).
   */
  private async changed(actorId: string): Promise<(string | null)[]> {
    const row = await this.actors
      .createQueryBuilder('actor')
      .leftJoin(ProfileAppearance, 'copy', 'copy.actorId = actor.id')
      .leftJoin(RemoteGroup, 'card', 'card.actorId = actor.id')
      .select('actor.type', 'type')
      .addSelect('actor.iconUrl', 'iconUrl')
      .addSelect('actor.imageUrl', 'imageUrl')
      .addSelect('copy.avatarSource', 'personAvatar')
      .addSelect('copy.coverSource', 'personCover')
      .addSelect('card.actorId IS NOT NULL', 'hasCard')
      .addSelect('card.avatarSource', 'cardAvatar')
      .addSelect('card.coverSource', 'cardCover')
      .where('actor.id = :actorId', { actorId })
      .andWhere('actor.domain IS NOT NULL')
      .getRawOne<{
        type: Actor['type'];
        iconUrl: string | null;
        imageUrl: string | null;
        personAvatar: string | null;
        personCover: string | null;
        hasCard: boolean;
        cardAvatar: string | null;
        cardCover: string | null;
      }>();
    if (!row) return [];
    const pictures: [string | null, string | null][] =
      row.type === 'person'
        ? [
            [row.iconUrl, row.personAvatar],
            // Copied by their page alone, from what their server shows;
            // gone from their document (hidden there), the copy goes too.
            ...(row.imageUrl === null && row.personCover !== null
              ? [[null, row.personCover] as [null, string]]
              : []),
          ]
        : row.type === 'group' && row.hasCard
          ? [
              [row.iconUrl, row.cardAvatar],
              [row.imageUrl, row.cardCover],
            ]
          : [];
    return pictures
      .filter(([url, source]) => url !== source)
      .map(([url]) => url);
  }
}
