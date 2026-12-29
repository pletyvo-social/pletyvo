import { ConfigService } from '@nestjs/config';
import { OutboxRelay } from '@nestjs/outbox';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import type { Env } from '../src/config/env.schema.js';
import { RemoteActorPicturesProcessor } from '../src/federation/remote-actor-pictures.processor.js';
import { RemotePostPicturesProcessor } from '../src/federation/remote-post-pictures.processor.js';
import { FriendWallsProcessor } from '../src/profiles/friend-walls.processor.js';
import {
  PendingPhotosProcessor,
  PendingVideosProcessor,
} from '../src/posts/pending-posts.processors.js';
import { PushProcessor } from '../src/notifications/push.processor.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { TEST_VAPID } from './support/push.js';
import {
  actorUri,
  deliver,
  remoteActivity,
  remoteHandle,
  until,
} from './support/remote-friends.js';
import { RemoteServer } from './support/remote-server.js';

/** Every `@Cron()` job of the app. */
const CLEANUPS = [
  'attachments-cleanup',
  'media-cleanup',
  'group-keys-cleanup',
  'group-messages-cleanup',
  'message-retention-cleanup',
  'notifications-cleanup',
  'pending-posts-requeue',
  'published-drafts-cleanup',
  'outbox-dead-letters-cleanup',
  'refresh-token-cleanup',
  'retry-media-deletions',
  'undone-likes-cleanup',
  'uploads-cleanup',
  'relayed-writes-cleanup',
];

/** Each scheduled job of `t`, by name: whether it is running. */
const cronJobs = (t: TestApp) =>
  Object.fromEntries(
    [...t.app.get(SchedulerRegistry).getCronJobs()].map(([name, job]) => [
      name,
      job.isActive,
    ]),
  );

const all = (active: boolean) =>
  Object.fromEntries(CLEANUPS.map((name) => [name, active]));

/**
 * A web instance with BACKGROUND_JOBS=false beside a worker, on one
 * database and one Redis, as a split install runs them: the web instance
 * answers HTTP and records the work, the worker does it.
 */
describe('Background jobs (e2e)', () => {
  let web: TestApp;
  let worker: TestApp | undefined;
  let remote: RemoteServer;
  let redis: Redis;
  let channel: string;

  beforeAll(async () => {
    // Push on, so it is the background jobs that keep the sender stopped.
    web = await createTestApp({ backgroundJobs: false, vapid: TEST_VAPID });
    remote = await RemoteServer.start();
    const config: ConfigService<Env, true> = web.app.get(ConfigService);
    redis = new Redis(config.get('REDIS_URL', { infer: true }));
    channel = `${config.get('REDIS_PREFIX', { infer: true })}fedify:channel`;
  });

  afterAll(async () => {
    await worker?.app.close();
    await web.app.close();
    await remote.stop();
    await redis.quit();
  });

  /** How many instances take tasks from federation's queue: each listens on its channel. */
  const queueListeners = async () => {
    const [, count] = (await redis.pubsub('NUMSUB', channel)) as [
      string,
      number,
    ];
    return count;
  };

  /** The outbox's messages, and whether a relay has claimed each. */
  const outbox = () =>
    web.app
      .get(DataSource)
      .query<{ topic: string; claimed: boolean }[]>(
        'SELECT topic, lease_owner IS NOT NULL AS claimed FROM nest_outbox.messages',
      );

  it('runs none of them where they are off', async () => {
    expect(cronJobs(web)).toEqual(all(false));
    expect(web.app.get(OutboxRelay).running).toBe(false);
    expect(web.app.get(PushProcessor).worker.isRunning()).toBe(false);
    expect(web.app.get(PendingPhotosProcessor).worker.isRunning()).toBe(false);
    expect(web.app.get(PendingVideosProcessor).worker.isRunning()).toBe(false);
    expect(web.app.get(RemoteActorPicturesProcessor).worker.isRunning()).toBe(
      false,
    );
    expect(web.app.get(RemotePostPicturesProcessor).worker.isRunning()).toBe(
      false,
    );
    expect(web.app.get(FriendWallsProcessor).worker.isRunning()).toBe(false);
    expect(await queueListeners()).toBe(0);
  });

  it('records the work where they are off, and a worker does it', async () => {
    const person = await registerUser(web);
    const actor = actorUri(web, person);
    await web
      .http()
      .post('/api/v1/friends/requests')
      .set(person.auth)
      .send({ address: remoteHandle(remote) })
      .expect(200);

    // Recorded, and still waiting after a few of a relay's polls.
    expect(await outbox()).toEqual([
      { topic: expect.any(String), claimed: false },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(await outbox()).toEqual([
      { topic: expect.any(String), claimed: false },
    ]);
    expect(remote.received).toEqual([]);

    worker = await createTestApp({ vapid: TEST_VAPID });
    expect(cronJobs(worker)).toEqual(all(true));
    expect(worker.app.get(OutboxRelay).running).toBe(true);
    await until(async () => worker!.app.get(PushProcessor).worker.isRunning());
    await until(async () =>
      worker!.app.get(RemoteActorPicturesProcessor).worker.isRunning(),
    );
    await until(async () =>
      worker!.app.get(RemotePostPicturesProcessor).worker.isRunning(),
    );
    await until(async () =>
      worker!.app.get(FriendWallsProcessor).worker.isRunning(),
    );
    await until(async () => (await queueListeners()) === 1);

    // The worker's relay hands the Follow to federation's queue, and its
    // queue delivers it.
    const follow = await remote.waitFor(
      (activity) => activity.type === 'Follow' && activity.actor === actor,
    );
    await until(async () => (await outbox()).length === 0);

    // An activity the web instance receives is queued, and the worker
    // processes it: the remote accepts, and follows back.
    const inbox = `/users/${person.account.username}/inbox`;
    const accept = remoteActivity(remote, 'Accept', {
      id: follow.id,
      type: 'Follow',
      actor,
      object: remote.actorId,
    });
    expect(await deliver(web, remote, inbox, accept)).toBe(202);
    const back = remoteActivity(remote, 'Follow', actor);
    expect(await deliver(web, remote, inbox, back)).toBe(202);
    await until(async () => {
      const res = await web
        .http()
        .get('/api/v1/friends')
        .set(person.auth)
        .expect(200);
      return (res.body.items as { actor: { handle: string } }[]).some(
        (item) => item.actor.handle === remoteHandle(remote),
      );
    });
    await remote.waitFor(
      (activity) =>
        activity.type === 'Accept' &&
        (activity.object as { id?: string } | undefined)?.id === back.id,
    );
  });
});
