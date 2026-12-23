import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type DocumentLoaderOptions, FetchError } from '@fedify/fedify';
import { isActor } from '@fedify/vocab';
import type { Job } from 'bullmq';
import { IsNull, Not, Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import {
  BACKGROUND_JOBS,
  type BackgroundJobsSettings,
  ConsumerFailures,
} from '../common/background-jobs.js';
import { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { RemoteGroup } from '../groups/remote-group.entity.js';
import { ProfileAppearance } from '../profiles/profile-appearance.entity.js';
import {
  FEDERATION_SETTINGS,
  FederationService,
  type FederationSettings,
} from './federation.service.js';
import { Budget, LATER } from './relay-budget.js';
import { toRemoteActor } from './remote-actor.js';
import {
  REMOTE_ACTOR_PICTURES_QUEUE,
  type RemoteActorJob,
  type RemoteActorJobName,
  type RemotePicturesJobData,
} from './remote-actor-pictures.jobs.js';
import { RemotePictures } from './remote-pictures.js';
import { RemoteWallPosts } from './remote-wall-posts.js';
import { UnusablePictures } from './unusable-pictures.js';

/** How long an actor's document may take to come. */
const DOCUMENT_TIMEOUT_MS = 10_000;

/** Whether a fetch failed as its server answered that there is nothing there. */
const isGone = (error: unknown) =>
  error instanceof FetchError &&
  (error.response?.status === 404 || error.response?.status === 410);

/** A copy as it is to be: its picture (none when the document has none), and where it came from. */
type Copy = { mediaId: string | null; source: string | null };

/**
 * Works on remote actors, one job at a time and at most two a second, so
 * no server is asked much at once (RemoteActorPicturesJobs queues them):
 *
 * - `pictures`: copies here what the actor's document names as its
 *   pictures when it changed there (`*_source`), so lists show them from
 *   here (ProfilesService.summaries, RemoteGroupsService.summaries): a
 *   person's avatar into their profile_appearance row (made on the first
 *   copy), a group's avatar and cover into its card, when it has one.
 *   Missing means removed: the copy goes. A picture that may still come
 *   has the job tried again later; one that can't be had leaves the copy
 *   as it was, and isn't asked for again for a day (UnusablePictures).
 *   A person's cover is left to their page, which copies it from what
 *   their server shows, but for one their document no longer has (a
 *   profile hidden there, whose page is found by nobody then): its copy
 *   goes. Nothing is asked of a blocked server.
 * - `document`: reads the actor's document again and stores it
 *   (`upsertRemote`), which queues the copy of its pictures.
 * - `post`: copies the pictures of a post or comment another Pletyvo
 *   server sent (RemoteWallPosts.copyPictures()), so feeds show them.
 *
 * Runs only where the background jobs run (BACKGROUND_JOBS): elsewhere
 * these are only queued, for a worker to do.
 */
@Processor(REMOTE_ACTOR_PICTURES_QUEUE, {
  concurrency: 1,
  limiter: { max: 2, duration: 1000 },
  autorun: false,
})
export class RemoteActorPicturesProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(RemoteActorPicturesProcessor.name);

  constructor(
    @InjectRepository(Actor) private readonly actors: Repository<Actor>,
    @InjectRepository(ProfileAppearance)
    private readonly appearances: Repository<ProfileAppearance>,
    @InjectRepository(RemoteGroup)
    private readonly cards: Repository<RemoteGroup>,
    private readonly remotePictures: RemotePictures,
    private readonly unusable: UnusablePictures,
    private readonly stored: ActorsService,
    private readonly federation: FederationService,
    @Inject(FEDERATION_SETTINGS) private readonly settings: FederationSettings,
    private readonly blocks: FederationBlocks,
    @Inject(BACKGROUND_JOBS) private readonly jobs: BackgroundJobsSettings,
    private readonly failures: ConsumerFailures,
    private readonly wallPosts: RemoteWallPosts,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    if (!this.jobs.enabled) return;
    // Started by hand, as PushProcessor is: a run ends only when the worker
    // closes on shutdown; any other end restarts the process.
    const ended = (error?: unknown) => {
      if (!this.worker.closing)
        this.failures.stopped('The copier of remote pictures', error);
    };
    this.worker.run().then(() => ended(), ended);
  }

  async process(
    job: Job<RemotePicturesJobData, void, RemoteActorJobName>,
  ): Promise<void> {
    const { name, data } = job as RemoteActorJob;
    if (name === 'post') {
      if (await this.wallPosts.copyPictures(data))
        throw new Error(`Pictures of post ${data.postId} may still come`);
    } else if (name === 'pictures') await this.pictures(data.actorId);
    else await this.document(data.actorId);
  }

  /**
   * Logs a job the queue gives up on (out of tries), which it then
   * removes: its id and the reason, which names ids only.
   */
  @OnWorkerEvent('failed')
  onFailed(
    job: Job<RemotePicturesJobData, void, RemoteActorJobName> | undefined,
    error: Error,
  ): void {
    if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
    this.logger.warn(`Gave up on ${job.id}: ${error.message}`);
  }

  /** The `pictures` job: throws when a picture may still come, to be tried again. */
  async pictures(actorId: string): Promise<void> {
    const actor = await this.actors.findOneBy({ id: actorId });
    if (!actor?.domain) return;
    if (await this.blocks.isBlockedUrl(actor.uri)) return;
    const budget = new Budget();
    const later =
      actor.type === 'person'
        ? await this.personPictures(actor, budget)
        : actor.type === 'group'
          ? await this.groupPictures(actor, budget)
          : false;
    if (later) throw new Error(`Pictures of ${actorId} may still come`);
    // Stored again while this ran: its job wasn't queued again (this one
    // was running), so this one runs again, with what it says now (a
    // person's image too: one gone takes their cover copy along).
    const now = await this.actors.findOneBy({ id: actorId });
    if (
      now &&
      (now.iconUrl !== actor.iconUrl || now.imageUrl !== actor.imageUrl)
    )
      throw new Error(`Pictures of ${actorId} changed meanwhile`);
  }

  /**
   * The `document` job. A document its server answers is gone (404, 410)
   * is noted read all the same, so the backfill doesn't queue it again at
   * every start; their next contact reads it again.
   */
  async document(actorId: string): Promise<void> {
    const actor = await this.actors.findOneBy({ id: actorId });
    if (!actor?.domain) return;
    if (await this.blocks.isBlockedUrl(actor.uri)) return;
    const ctx = this.federation.context();
    // Fedify answers null whatever the reason; this keeps the reasons.
    const failures: unknown[] = [];
    const object = await ctx
      .lookupObject(actor.uri, {
        signal: AbortSignal.timeout(DOCUMENT_TIMEOUT_MS),
        documentLoader: (url: string, options?: DocumentLoaderOptions) =>
          ctx.documentLoader(url, options).catch((error: unknown) => {
            failures.push(error);
            throw error;
          }),
      })
      .catch((error: unknown) => {
        // The kind of failure only: its message may name the other server.
        const kind = error instanceof Error ? error.name : 'unknown';
        throw new Error(`The document of ${actorId} didn't come: ${kind}`);
      });
    const input = isActor(object)
      ? await toRemoteActor(
          object,
          ctx.documentLoader,
          this.settings.allowInsecure,
        )
      : null;
    // Gone, silent, or the document of someone else.
    if (input?.uri !== actor.uri) {
      if (failures.some(isGone))
        await this.actors.update(
          { id: actor.id },
          { documentReadAt: () => 'now()' },
        );
      this.logger.log(`No document of ${actorId}`);
      return;
    }
    await this.stored.upsertRemote(input);
  }

  /**
   * A person's avatar, and their cover copy gone once their document has
   * no cover. Whether the avatar may still come.
   */
  private async personPictures(actor: Actor, budget: Budget): Promise<boolean> {
    const copy = await this.appearances.findOneBy({ actorId: actor.id });
    if (actor.imageUrl === null && copy?.coverSource)
      // Attached nowhere then: the media cleanup deletes it.
      await this.appearances.update(
        { actorId: actor.id, coverSource: Not(IsNull()) },
        { coverMediaId: null, coverSource: null },
      );
    const avatar = await this.copied(
      actor,
      actor.iconUrl,
      copy?.avatarSource ?? null,
      'avatar',
      budget,
    );
    if (avatar === LATER) return true;
    if (!avatar) return false;
    if (avatar.mediaId === null) {
      await this.appearances.update(
        { actorId: actor.id },
        { avatarMediaId: null, avatarSource: null },
      );
      return false;
    }
    // The person's first copy makes their row, with its defaults.
    await this.appearances.upsert(
      {
        actorId: actor.id,
        avatarMediaId: avatar.mediaId,
        avatarSource: avatar.source,
      },
      ['actorId'],
    );
    return false;
  }

  /** A group's avatar and cover, on its card. Whether one may still come. */
  private async groupPictures(actor: Actor, budget: Budget): Promise<boolean> {
    const card = await this.cards.findOneBy({ actorId: actor.id });
    if (!card) return false;
    const [avatar, cover] = await Promise.all([
      this.copied(actor, actor.iconUrl, card.avatarSource, 'avatar', budget),
      this.copied(actor, actor.imageUrl, card.coverSource, 'cover', budget),
    ]);
    const changes: Partial<RemoteGroup> = {};
    if (avatar && avatar !== LATER)
      Object.assign(changes, {
        avatarMediaId: avatar.mediaId,
        avatarSource: avatar.source,
      });
    if (cover && cover !== LATER)
      Object.assign(changes, {
        coverMediaId: cover.mediaId,
        coverSource: cover.source,
      });
    // Gone meanwhile (nobody here is in it any more): nothing to change.
    if (Object.keys(changes).length > 0)
      await this.cards.update({ actorId: actor.id }, changes);
    return avatar === LATER || cover === LATER;
  }

  /**
   * What becomes of a copy whose picture is at `url` now and came from
   * `source`: null to leave it as it is (unchanged, or the picture can't
   * be had, now or lately), none when `url` is null, a new copy, or LATER.
   */
  private async copied(
    owner: Actor,
    url: string | null,
    source: string | null,
    kind: 'avatar' | 'cover',
    budget: Budget,
  ): Promise<Copy | null | typeof LATER> {
    if (url === source) return null;
    if (url === null) return { mediaId: null, source: null };
    if (await this.unusable.has(owner.id, url)) return null;
    const mediaId = await this.remotePictures.copy(
      owner,
      { url, alt: null },
      kind,
      budget,
    );
    if (mediaId === LATER) return LATER;
    if (mediaId === null) {
      await this.unusable.remember(owner.id, url);
      return null;
    }
    return { mediaId, source: url };
  }
}
