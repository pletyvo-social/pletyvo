import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { MockInstance } from 'vitest';
import { ActorsService } from '../src/actors/actors.service.js';
import type { Env } from '../src/config/env.schema.js';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
} from '../src/federation/federation.service.js';
import { RemoteActorPicturesBackfill } from '../src/federation/remote-actor-pictures.backfill.js';
import { RemoteActorPicturesJobs } from '../src/federation/remote-actor-pictures.jobs.js';
import { RemoteActorPicturesProcessor } from '../src/federation/remote-actor-pictures.processor.js';
import { MAX_UPLOAD_BYTES } from '../src/media/media-options.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { geotaggedJpeg } from './support/images.js';
import {
  befriendRemote,
  deliver,
  remoteActivity,
  until,
} from './support/remote-friends.js';
import { RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';

interface FeedItem {
  url: string;
  author: { handle: string; avatar: { url: string } | null };
}

describe('Pictures of people on other servers (e2e)', () => {
  let t: TestApp;
  let remote: RemoteServer;

  beforeAll(async () => {
    t = await createTestApp();
    remote = await RemoteServer.start();
  });

  afterAll(async () => {
    await t.app.close();
    await remote.stop();
  });

  afterEach(() => vi.restoreAllMocks());

  const db = () => t.app.get(DataSource);
  const base = () =>
    t.app.get<ConfigService<Env, true>>(ConfigService).get('INSTANCE_URL', {
      infer: true,
    });
  const host = () => new URL(remote.origin).host;
  /** How often the remote server was asked for `path`. */
  const asked = (path: string) =>
    remote.gets.filter((get) => get.path === path).length;
  const picture = () => geotaggedJpeg(40, 30);

  const feed = async (of: Person) =>
    (await t.http().get('/api/v1/feed').set(of.auth).expect(200)).body
      .items as FeedItem[];

  /** The copy of the actor's avatar here, as stored: null without one. */
  const avatarOf = async (actorId: string) => {
    const [row] = await db().query<
      { media: string | null; source: string | null }[]
    >(
      `SELECT avatar_media_id AS media, avatar_source AS source
         FROM profile_appearance WHERE actor_id = $1`,
      [actorId],
    );
    return row?.media ? row : null;
  };

  it('a remote person’s avatar shows in their summary once copied', async () => {
    remote.serveBytes('/media/remote-avatar.jpg', await picture());
    remote.actorFields = {
      icon: { type: 'Image', url: `${remote.origin}/media/remote-avatar.jpg` },
    };
    const olena = await registerUser(t);
    await befriendRemote(t, olena, remote);

    const note = {
      id: `${remote.origin}/notes/with-avatar`,
      type: 'Note',
      attributedTo: remote.actorId,
      to: [PUBLIC],
      cc: [remote.followersId],
      content: '<p>Привіт</p>',
      published: '2026-12-20T10:00:00Z',
    };
    expect(
      await deliver(
        t,
        remote,
        '/inbox',
        remoteActivity(remote, 'Create', note),
      ),
    ).toBe(202);

    let item: FeedItem | undefined;
    await until(async () => {
      item = (await feed(olena)).find((post) => post.url === note.id);
      return Boolean(item?.author.avatar);
    });
    // A copy here: the browser never asks the other server.
    expect(item!.author.avatar!.url.startsWith(base())).toBe(true);
    // Copied once, however often the person was stored meanwhile.
    expect(asked('/media/remote-avatar.jpg')).toBe(1);
  });

  describe('an avatar that can’t be had safely', () => {
    let people = 0;
    /**
     * A remote person stored with their avatar at `path` while `settings`
     * hold, once the copy of their pictures has run (and not failed).
     */
    const storedWith = async (
      path: string,
      settings: Partial<FederationSettings> = {},
    ) => {
      people += 1;
      const federation = t.app.get<FederationSettings>(FEDERATION_SETTINGS);
      const before = { ...federation };
      const run: MockInstance<RemoteActorPicturesProcessor['pictures']> =
        vi.spyOn(t.app.get(RemoteActorPicturesProcessor), 'pictures');
      Object.assign(federation, settings);
      try {
        const id = `${remote.origin}/people/unsafe-${people}`;
        const actor = await t.app.get(ActorsService).upsertRemote({
          type: 'person',
          uri: id,
          username: `unsafe${people}`,
          domain: host(),
          inboxUrl: `${id}/inbox`,
          sharedInboxUrl: null,
          displayName: 'Unsafe',
          summary: null,
          iconUrl: `${remote.origin}${path}`,
          imageUrl: null,
          publicKeyPem: null,
        });
        await until(async () =>
          run.mock.calls.some(([actorId]) => actorId === actor.id),
        );
        const index = run.mock.calls.findIndex(
          ([actorId]) => actorId === actor.id,
        );
        // Done, not failed: it isn't tried again.
        await run.mock.results[index].value;
        return actor;
      } finally {
        Object.assign(federation, before);
      }
    };

    it('an http avatar is not copied', async () => {
      remote.serveBytes('/media/plain.jpg', await picture());
      const actor = await storedWith('/media/plain.jpg', {
        allowInsecure: false,
      });
      expect(asked('/media/plain.jpg')).toBe(0);
      expect(await avatarOf(actor.id)).toBeNull();
    });

    it('an avatar at a private address is not copied', async () => {
      remote.serveBytes('/media/private.jpg', await picture());
      const actor = await storedWith('/media/private.jpg', {
        allowPrivateAddress: false,
      });
      expect(asked('/media/private.jpg')).toBe(0);
      expect(await avatarOf(actor.id)).toBeNull();
    });

    it('an avatar behind a redirect is not copied', async () => {
      remote.serveWith('/media/moved.jpg', () => 302);
      const actor = await storedWith('/media/moved.jpg');
      expect(asked('/media/moved.jpg')).toBe(1);
      expect(await avatarOf(actor.id)).toBeNull();
    });

    it('an avatar over the upload limit is not copied', async () => {
      remote.serveBytes('/media/huge.jpg', Buffer.alloc(MAX_UPLOAD_BYTES + 1));
      const actor = await storedWith('/media/huge.jpg');
      expect(asked('/media/huge.jpg')).toBe(1);
      expect(await avatarOf(actor.id)).toBeNull();
    });
  });

  it('asks once a day for an avatar that can’t be had, and at once for a new one', async () => {
    remote.serveWith('/media/missing.jpg', () => 404);
    remote.serveBytes('/media/found.jpg', await picture());
    const jobs = t.app.get(RemoteActorPicturesJobs);
    const listened = vi.spyOn(jobs, 'stored');
    const queued = vi.spyOn(jobs, 'pictures');
    const run = vi.spyOn(t.app.get(RemoteActorPicturesProcessor), 'pictures');
    /** Waits until the `nth` call of `spy` that `about` accepts has finished. */
    const finished = async <A extends unknown[]>(
      spy: MockInstance<(...args: A) => Promise<void>>,
      about: (...args: A) => boolean,
      nth: number,
    ) => {
      const indexes = () =>
        spy.mock.calls.flatMap((args, index) =>
          about(...args) ? [index] : [],
        );
      await until(async () => indexes().length >= nth);
      await spy.mock.results[indexes()[nth - 1]].value;
    };
    const id = `${remote.origin}/people/missing`;
    const input = {
      type: 'person' as const,
      uri: id,
      username: 'missing',
      domain: host(),
      inboxUrl: `${id}/inbox`,
      sharedInboxUrl: null,
      displayName: 'Missing',
      summary: null,
      iconUrl: `${remote.origin}/media/missing.jpg`,
      imageUrl: null,
      publicKeyPem: null,
    };
    const actors = t.app.get(ActorsService);
    const actor = await actors.upsertRemote(input);
    const mine = (actorId: string) => actorId === actor.id;
    await finished(run, mine, 1);
    expect(asked('/media/missing.jpg')).toBe(1);

    // Their next activity: the same address isn't asked for again.
    await actors.upsertRemote(input);
    await finished(listened, (event) => event.actorId === actor.id, 2);
    expect(queued.mock.calls.filter(([actorId]) => mine(actorId))).toHaveLength(
      1,
    );
    expect(asked('/media/missing.jpg')).toBe(1);
    expect(await avatarOf(actor.id)).toBeNull();

    // A new avatar is asked for at once.
    await actors.upsertRemote({
      ...input,
      iconUrl: `${remote.origin}/media/found.jpg`,
    });
    await finished(run, mine, 2);
    expect(asked('/media/found.jpg')).toBe(1);
    expect((await avatarOf(actor.id))?.source).toBe(
      `${remote.origin}/media/found.jpg`,
    );
  });

  it('a person followed here with no document read is re-read at start', async () => {
    const olena = await registerUser(t);
    const [{ id: olenaActor }] = await db().query<{ id: string }[]>(
      'SELECT id FROM actors WHERE username = $1 AND domain IS NULL',
      [olena.account.username],
    );
    remote.serveBytes('/media/old-avatar.jpg', await picture());
    remote.serve(
      '/people/old',
      remote.personAt('/people/old', {
        preferredUsername: 'old',
        name: 'Нове імʼя',
        icon: { type: 'Image', url: `${remote.origin}/media/old-avatar.jpg` },
      }),
    );
    remote.serve(
      '/people/unfollowed',
      remote.personAt('/people/unfollowed', {
        preferredUsername: 'unfollowed',
      }),
    );
    /** A remote person stored before documents were read for pictures. */
    const storedLongAgo = async (path: string) => {
      const [{ id }] = await db().query<{ id: string }[]>(
        `INSERT INTO actors (type, username, domain, uri, inbox_url, display_name)
         VALUES ('person', $1, $2, $3, $4, 'Старе імʼя') RETURNING id`,
        [
          path.split('/').at(-1),
          host(),
          `${remote.origin}${path}`,
          `${remote.origin}${path}/inbox`,
        ],
      );
      return id;
    };
    const old = await storedLongAgo('/people/old');
    const unfollowed = await storedLongAgo('/people/unfollowed');
    await db().query(
      `INSERT INTO follows (follower_actor_id, followed_actor_id, status)
       VALUES ($1, $2, 'accepted')`,
      [olenaActor, old],
    );

    // Another instance starts: the backfill runs where background jobs do.
    const worker = await createTestApp();
    try {
      await until(async () => (await avatarOf(old)) !== null);
    } finally {
      await worker.app.close();
    }
    const [row] = await db().query<
      { name: string; read: boolean; icon: string }[]
    >(
      `SELECT display_name AS name, document_read_at IS NOT NULL AS read,
              icon_url AS icon FROM actors WHERE id = $1`,
      [old],
    );
    expect(row).toEqual({
      name: 'Нове імʼя',
      read: true,
      icon: `${remote.origin}/media/old-avatar.jpg`,
    });
    expect((await avatarOf(old))!.source).toBe(
      `${remote.origin}/media/old-avatar.jpg`,
    );
    // Nobody here follows or is followed by them: left for their next contact.
    expect(asked('/people/unfollowed')).toBe(0);
    const [stranger] = await db().query<{ read: boolean }[]>(
      'SELECT document_read_at IS NOT NULL AS read FROM actors WHERE id = $1',
      [unfollowed],
    );
    expect(stranger.read).toBe(false);
  });

  it('a person whose document is gone there is noted read, and not queued again at the next start', async () => {
    const olena = await registerUser(t);
    const [{ id: olenaActor }] = await db().query<{ id: string }[]>(
      'SELECT id FROM actors WHERE username = $1 AND domain IS NULL',
      [olena.account.username],
    );
    const followed = async (name: string) => {
      const [{ id }] = await db().query<{ id: string }[]>(
        `INSERT INTO actors (type, username, domain, uri, inbox_url, display_name)
         VALUES ('person', $1, $2, $3, $4, 'Зникла') RETURNING id`,
        [
          name,
          host(),
          `${remote.origin}/people/${name}`,
          `${remote.origin}/people/${name}/inbox`,
        ],
      );
      await db().query(
        `INSERT INTO follows (follower_actor_id, followed_actor_id, status)
         VALUES ($1, $2, 'accepted')`,
        [olenaActor, id],
      );
      return id;
    };
    const [gone, missing, busy] = await Promise.all(
      (
        [
          ['gone_for_good', 410],
          ['never_there', 404],
          ['busy_now', 503],
        ] as const
      ).map(([name, status]) => {
        remote.serve(`/people/${name}`, status);
        return followed(name);
      }),
    );
    const processor = t.app.get(RemoteActorPicturesProcessor);
    await processor.document(gone);
    await processor.document(missing);
    await processor.document(busy);

    const read = await db().query<{ id: string }[]>(
      `SELECT id FROM actors WHERE id = ANY($1) AND document_read_at IS NOT NULL`,
      [[gone, missing, busy]],
    );
    expect(read.map((row) => row.id).sort()).toEqual([gone, missing].sort());
    // Still unread, the busy one is queued at the next start; the gone are not.
    const queued = vi
      .spyOn(t.app.get(RemoteActorPicturesJobs), 'documents')
      .mockResolvedValue(undefined);
    await t.app.get(RemoteActorPicturesBackfill).queueUnread();
    const ids = queued.mock.calls.flatMap(([batch]) => [...batch]);
    expect(ids).toContain(busy);
    expect(ids).not.toContain(gone);
    expect(ids).not.toContain(missing);
  });
});
