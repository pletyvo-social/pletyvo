import { Logger } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { FRIEND_WALLS_QUEUE } from '../src/profiles/friend-walls.jobs.js';
import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import { DataSource } from 'typeorm';
import { newId } from '../src/common/ids.js';
import { FederationBlocks } from '../src/federation-blocks/federation-blocks.service.js';
import { MediaCleanup } from '../src/media/media.cleanup.js';
import type { User } from '../src/users/user.entity.js';
import { RemotePeopleService } from '../src/profiles/remote-people.service.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  actorUri,
  befriendRemote,
  deliver,
  remoteActivity,
  remoteHandle,
  until,
} from './support/remote-friends.js';
import { Reply, RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

/**
 * This server relaying what its people ask of a person on another Pletyvo
 * server (A, played by a RemoteServer answering the API between servers
 * for people): their page and their wall.
 */
describe('People of other Pletyvo servers, through this one (e2e)', () => {
  let t: TestApp;
  let a: RemoteServer;
  let names = 0;

  beforeAll(async () => {
    t = await createTestApp();
    a = await RemoteServer.start();
    a.speaksPletyvo();
  });

  afterAll(async () => {
    // The app first: nothing it still sends then finds the server gone.
    await t.app.close();
    await a.stop();
  });

  const http = () => t.http();
  const db = () => t.app.get(DataSource);
  const host = () => new URL(a.origin).host;
  const base = () => t.app.get(ConfigService).get<string>('INSTANCE_URL')!;
  const keyOf = (person: Person) => `${actorUri(t, person)}#main-key`;
  const asked = (path: string) => a.gets.filter((g) => g.path === path).length;
  const picture = () =>
    sharp({
      create: { width: 40, height: 30, channels: 3, background: '#3a5' },
    })
      .png()
      .toBuffer();
  const image = (path: string) => ({
    url: `${a.origin}${path}`,
    smallUrl: `${a.origin}${path}`,
    width: 40,
    height: 30,
    alt: null,
  });

  /** A person on A, as their server's card shows them; `changes` over it. */
  const card = (
    name: string,
    uri: string,
    changes: Record<string, unknown> = {},
  ) => ({
    username: name,
    handle: `@${name}@${host()}`,
    uri,
    displayName: 'Оксана Коваль',
    summary: 'Пишу про Поділ.',
    links: [{ label: 'Сайт', url: 'https://example.org/' }],
    location: 'Київ',
    music: 'Океан Ельзи',
    quote: null,
    appearance: {
      accent: 'oak',
      coverPattern: 'stripes',
      layout: { sections: ['about', 'links', 'music', 'wall'] },
      avatar: null,
      cover: null,
    },
    counts: { posts: 3, groups: 1, friends: 5, photos: 2 },
    ...changes,
  });

  /** A person on A, with a document (over `document`) and a card (over `changes`). */
  const person = (
    document: Record<string, unknown> = {},
    changes: Record<string, unknown> = {},
  ) => {
    const name = `oksana${++names}`;
    const uri = `${a.origin}/users/${name}`;
    a.webFinger(name, uri);
    a.serve(
      `/users/${name}`,
      a.personAt(`/users/${name}`, {
        preferredUsername: name,
        name: 'Оксана',
        summary: '<p>Про мене <b>з документа</b></p>',
        ...document,
      }),
    );
    a.serveWith(`/people-api/people/${name}`, () => card(name, uri, changes));
    a.serveWith(`/people-api/people/${name}/posts`, () => ({
      items: [],
      nextCursor: null,
    }));
    return { name, uri, handle: `@${name}@${host()}` };
  };

  const profile = (handle: string, who?: Person) => {
    const req = http().get(`/api/v1/profiles/${encodeURIComponent(handle)}`);
    return who ? req.set(who.auth) : req;
  };
  const wall = (handle: string, who: Person) =>
    http()
      .get(`/api/v1/walls/${encodeURIComponent(handle)}/posts`)
      .set(who.auth);

  /** A post on the wall of A's own actor (`remote`), written by them. */
  const wallPost = (content: string, visibility: 'public' | 'followers') => ({
    uri: `${a.origin}/posts/${newId()}`,
    author: {
      uri: a.actorId,
      handle: remoteHandle(a),
      name: 'Remote Person',
      type: 'person',
    },
    contentHtml: content,
    media: [],
    visibility,
    pinned: false,
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    editedAt: null,
  });

  /** A post on the wall of `p` (made by `person()`), written by them. */
  const postBy = (
    p: { uri: string; handle: string },
    content: string,
    media: object[] = [],
  ) => ({
    uri: `${a.origin}/posts/${newId()}`,
    author: { uri: p.uri, handle: p.handle, name: 'Оксана', type: 'person' },
    contentHtml: content,
    media,
    visibility: 'public',
    pinned: false,
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    editedAt: null,
  });

  const albums = (handle: string, who: Person) =>
    http()
      .get(`/api/v1/profiles/${encodeURIComponent(handle)}/albums`)
      .set(who.auth);
  const album = (id: string, who: Person) =>
    http().get(`/api/v1/albums/${id}`).set(who.auth);
  const photos = (handle: string, who: Person) =>
    http()
      .get(`/api/v1/profiles/${encodeURIComponent(handle)}/photos`)
      .set(who.auth);

  /** An album on A, as its server lists it (`id` its id there); `changes` over it. */
  const remoteAlbum = (id: string, changes: Record<string, unknown> = {}) => ({
    id,
    title: 'Карпати',
    description: 'Літо 2026',
    cover: null,
    photoCount: 0,
    createdAt: new Date(Date.now() - 3_600_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    ...changes,
  });
  /** A photo of an album on A, its picture served at `path`. */
  const remotePhoto = (path: string, caption: string | null = null) => ({
    id: newId(),
    image: image(path),
    caption,
    addedAt: new Date(Date.now() - 600_000).toISOString(),
  });
  /** A's second person (`/neighbour`), known here: their actor's id here. */
  const knownNeighbour = async () => {
    const [row] = await db().query<{ id: string }[]>(
      `INSERT INTO actors (type, username, domain, uri, inbox_url, display_name)
       VALUES ('person', 'neighbour', $1, $2, $3, 'Neighbour Person')
       ON CONFLICT (uri) DO UPDATE SET username = EXCLUDED.username
       RETURNING id`,
      [host(), a.neighbourId, `${a.neighbourId}/inbox`],
    );
    return row.id;
  };
  /** `person` and the actor `actorId` friends: each follows the other. */
  const befriendDirectly = async (person: Person, actorId: string) => {
    const [mine] = await db().query<{ id: string }[]>(
      'SELECT id FROM actors WHERE username = $1 AND domain IS NULL',
      [person.account.username],
    );
    for (const [follower, followed] of [
      [mine.id, actorId],
      [actorId, mine.id],
    ])
      await db().query(
        `INSERT INTO follows (id, follower_actor_id, followed_actor_id, status)
         VALUES ($1, $2, $3, 'accepted')`,
        [newId(), follower, followed],
      );
  };
  /** Pictures served by A, at new paths. */
  const servePictures = async (count: number) => {
    const paths: string[] = [];
    for (let n = 0; n < count; n++) {
      const path = `/media/photo-${newId()}.png`;
      a.serveBytes(path, await picture());
      paths.push(path);
    }
    return paths;
  };

  describe('the page', () => {
    it('shows a remote person’s page as their server answers it', async () => {
      // Typed within the 2000 characters a link may have there, and stored
      // percent-encoded: far longer.
      const longLink = `https://example.org/${'посилання/'.repeat(190)}`;
      const coverPath = `/media/cover-${newId()}.png`;
      a.serveBytes(coverPath, await picture());
      const p = person(
        {},
        {
          links: [{ label: 'Довге', url: new URL(longLink).href }],
          appearance: {
            accent: 'oak',
            coverPattern: 'stripes',
            layout: { sections: ['about', 'music', 'wall'] },
            avatar: null,
            cover: image(coverPath),
          },
        },
      );
      const olena = await registerUser(t);

      const res = await profile(p.handle, olena).expect(200);
      expect(res.body).toMatchObject({
        username: p.handle,
        handle: p.handle,
        url: p.uri,
        displayName: 'Оксана Коваль',
        verified: false,
        summary: 'Пишу про Поділ.',
        location: 'Київ',
        music: 'Океан Ельзи',
        quote: null,
        appearance: {
          accent: 'oak',
          coverPattern: 'stripes',
          layout: { sections: ['about', 'music', 'wall'] },
        },
        counts: { posts: 3, groups: 1, friends: 5, photos: 2, stickerPacks: 0 },
        isOwner: false,
        banned: false,
        friendship: 'none',
        permissions: { post: false },
      });
      expect(res.body.unreachable).toBeUndefined();
      expect(res.body.elsewhere).toBeUndefined();
      // A link as long as their server keeps, relayed whole.
      expect(res.body.links).toEqual([
        { label: 'Довге', url: new URL(longLink).href },
      ]);
      // The cover is a copy here: the browser never asks their server.
      expect(res.body.appearance.cover.url.startsWith(base())).toBe(true);
      await http()
        .get(new URL(res.body.appearance.cover.url).pathname)
        .expect(200);
      // Asked in the person's name.
      const asks = a.gets.filter(
        (g) => g.path === `/people-api/people/${p.name}`,
      );
      expect(asks.at(-1)?.signedBy).toBe(keyOf(olena));

      // Copied once.
      const again = await profile(p.handle, olena).expect(200);
      expect(again.body.appearance.cover.url).toBe(
        res.body.appearance.cover.url,
      );
      expect(asked(coverPath)).toBe(1);
    });

    it('drops the cover copy once their server shows none', async () => {
      const coverPath = `/media/dropped-${newId()}.png`;
      a.serveBytes(coverPath, await picture());
      let cover: object | null = image(coverPath);
      const p = person();
      a.serveWith(`/people-api/people/${p.name}`, () => ({
        ...card(p.name, p.uri),
        appearance: {
          accent: 'sand',
          coverPattern: 'weave',
          layout: { sections: ['about'] },
          avatar: null,
          cover,
        },
      }));
      const olena = await registerUser(t);
      const first = await profile(p.handle, olena).expect(200);
      expect(first.body.appearance.cover).not.toBeNull();
      cover = null;
      const later = await profile(p.handle, olena).expect(200);
      expect(later.body.appearance.cover).toBeNull();
      const [row] = await db().query<
        { media: string | null; source: string | null }[]
      >(
        `SELECT cover_media_id AS media, cover_source AS source
           FROM profile_appearance a JOIN actors ON actors.id = a.actor_id
          WHERE actors.uri = $1`,
        [p.uri],
      );
      expect(row).toEqual({ media: null, source: null });
    });

    it('a profile hidden there loses its cover copy here with the Update that drops its picture', async () => {
      const coverPath = `/media/hidden-${newId()}.png`;
      a.serveBytes(coverPath, await picture());
      const coverUrl = `${a.origin}${coverPath}`;
      a.actorFields = { image: { type: 'Image', url: coverUrl } };
      a.serveWith('/people-api/people/remote', () =>
        card('remote', a.actorId, {
          appearance: {
            accent: 'oak',
            coverPattern: 'stripes',
            layout: { sections: ['about'] },
            avatar: null,
            cover: image(coverPath),
          },
        }),
      );
      const coverOf = async () => {
        const [row] = await db().query<
          { media: string | null; source: string | null }[]
        >(
          `SELECT cover_media_id AS media, cover_source AS source
             FROM profile_appearance a JOIN actors ON actors.id = a.actor_id
            WHERE actors.uri = $1`,
          [a.actorId],
        );
        return row;
      };
      try {
        const olena = await registerUser(t);
        await profile(remoteHandle(a), olena).expect(200);
        const copied = await coverOf();
        expect(copied.source).toBe(coverUrl);
        expect(copied.media).not.toBeNull();

        // Hidden there: its document goes without a bio or pictures, and
        // its page there is found by nobody, so it is never opened here.
        a.actorFields = {};
        expect(
          await deliver(
            t,
            a,
            '/inbox',
            remoteActivity(
              a,
              'Update',
              a.personAt(new URL(a.actorId).pathname, {
                summary: undefined,
              }),
            ),
          ),
        ).toBe(202);
        await until(async () => (await coverOf()).media === null);
        expect(await coverOf()).toEqual({ media: null, source: null });

        // Attached nowhere now: the media cleanup deletes it.
        await db().query(
          `UPDATE media SET created_at = now() - interval '2 days' WHERE id = $1`,
          [copied.media],
        );
        await t.app.get(MediaCleanup).run();
        expect(
          await db().query('SELECT id FROM media WHERE id = $1', [
            copied.media,
          ]),
        ).toEqual([]);
      } finally {
        a.actorFields = {};
      }
    }, 20_000);

    it('a stranger and a friend each get what the server answers them', async () => {
      const friend = await registerUser(t);
      await befriendRemote(t, friend, a);
      const stranger = await registerUser(t);
      a.serveWith('/people-api/people/remote', (_url, signedBy) =>
        card('remote', a.actorId, {
          music: signedBy === keyOf(friend) ? 'Для друзів' : null,
        }),
      );

      const theirs = await profile(remoteHandle(a), friend).expect(200);
      expect(theirs.body).toMatchObject({
        music: 'Для друзів',
        friendship: 'friends',
      });
      const strangers = await profile(remoteHandle(a), stranger).expect(200);
      expect(strangers.body).toMatchObject({ music: null, friendship: 'none' });
    }, 30_000);

    it('reads their document again once a day, when the page is opened', async () => {
      const p = person();
      const olena = await registerUser(t);
      await profile(p.handle, olena).expect(200);
      await db().query(
        `UPDATE actors SET document_read_at = now() - interval '2 days' WHERE uri = $1`,
        [p.uri],
      );
      await profile(p.handle, olena).expect(200);
      await until(async () => {
        const [row] = await db().query<{ fresh: boolean }[]>(
          `SELECT document_read_at > now() - interval '1 hour' AS fresh
             FROM actors WHERE uri = $1`,
          [p.uri],
        );
        return row.fresh;
      });
    });
  });

  describe('a new friend’s wall', () => {
    const feedOf = async (who: Person) =>
      (
        (await http().get('/api/v1/feed').set(who.auth).expect(200)).body
          .items as { url: string }[]
      ).map((item) => item.url);

    it('fills the feed with their posts from before, once, without opening their page', async () => {
      const older = wallPost('<p>Давніше</p>', 'public');
      const forFriends = wallPost('<p>Для друзів</p>', 'followers');
      const askedBy: (string | null)[] = [];
      a.serveWith('/people-api/people/remote/posts', (_, signedBy) => {
        askedBy.push(signedBy);
        return { items: [forFriends, older], nextCursor: null };
      });
      const olena = await registerUser(t);
      expect(await feedOf(olena)).toEqual([]);
      await befriendRemote(t, olena, a);
      // In her name, whoever else's new friend they are.
      await until(
        async () =>
          askedBy.includes(keyOf(olena)) && (await feedOf(olena)).length === 2,
      );
      expect((await feedOf(olena)).toSorted()).toEqual(
        [older.uri, forFriends.uri].toSorted(),
      );
      expect(askedBy.filter((key) => key === keyOf(olena))).toHaveLength(1);
    }, 15_000);

    it('is asked for though it couldn’t be queued at first', async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      const queue = t.app.get<Queue>(getQueueToken(FRIEND_WALLS_QUEUE));
      const add = vi
        .spyOn(queue, 'addBulk')
        .mockRejectedValueOnce(new Error('Redis is down'));
      const olena = await registerUser(t);
      await befriendRemote(t, olena, a);
      await until(async () => add.mock.calls.length > 1);
      expect(add.mock.calls[1]).toEqual(add.mock.calls[0]);
      add.mockRestore();
    }, 15_000);

    it('is asked for again while their server is silent, and not once they are friends no more', async () => {
      const olena = await registerUser(t);
      await befriendRemote(t, olena, a);
      const people = t.app.get(RemotePeopleService);
      const rows = await db().query<{ id: string }[]>(
        `SELECT id FROM actors WHERE uri = ANY($1) ORDER BY domain NULLS FIRST`,
        [[actorUri(t, olena), a.actorId]],
      );
      const [me, friend] = rows.map((row) => row.id);
      a.serveWith('/people-api/people/remote/posts', () => 503);
      expect(await people.bringWall(me, friend)).toBe(true);
      a.serveWith('/people-api/people/remote/posts', () => ({
        items: [],
        nextCursor: null,
      }));
      expect(await people.bringWall(me, friend)).toBe(false);
      // It doesn't know of the friendship yet, and shows them to friends only.
      a.serveWith(
        '/people-api/people/remote/posts',
        () => new Reply(404, { errorCode: 'PROFILE_NOT_FOUND' }),
      );
      expect(await people.bringWall(me, friend)).toBe(true);
      // A picture that may still come: the post waits for it.
      const photo = {
        ...wallPost('', 'public'),
        media: [image('/files/late.png')],
      };
      a.serveWith('/people-api/people/remote/posts', () => ({
        items: [photo],
        nextCursor: null,
      }));
      a.serveWith('/files/late.png', () => 503);
      expect(await people.bringWall(me, friend)).toBe(true);
      a.serveBytes('/files/late.png', await picture());
      expect(await people.bringWall(me, friend)).toBe(false);
      const { items } = (await wall(remoteHandle(a), olena).expect(200))
        .body as { items: { url: string; media: unknown[] }[] };
      expect(items.find((i) => i.url === photo.uri)?.media).toHaveLength(1);

      // The author of a post there who can't be read right now, then can;
      // one who isn't there is waited for no more.
      const by = (path: string) => {
        const item = wallPost('<p>Гість</p>', 'public');
        item.author.uri = `${a.origin}${path}`;
        a.serveWith('/people-api/people/remote/posts', () => ({
          items: [item],
          nextCursor: null,
        }));
      };
      by('/users/guest');
      a.serve('/users/guest', 503);
      expect(await people.bringWall(me, friend)).toBe(true);
      a.serve('/users/guest', a.personAt('/users/guest'));
      expect(await people.bringWall(me, friend)).toBe(false);
      by('/users/nobody');
      a.serve('/users/nobody', 410);
      expect(await people.bringWall(me, friend)).toBe(false);

      // And read once more later on, whatever the first read got.
      const queue = t.app.get<Queue>(getQueueToken(FRIEND_WALLS_QUEUE));
      expect(await queue.getJob(`wall_${me}_${friend}_later`)).toBeTruthy();

      await http()
        .delete(`/api/v1/friends/${encodeURIComponent(remoteHandle(a))}`)
        .set(olena.auth)
        .expect(204);
      const before = asked('/people-api/people/remote/posts?limit=20');
      expect(await people.bringWall(me, friend)).toBe(false);
      expect(asked('/people-api/people/remote/posts?limit=20')).toBe(before);
    });
  });

  describe('a friend’s posts for friends', () => {
    it('a followers post shown to a friend is not shown to a non-friend here', async () => {
      const friend = await registerUser(t);
      await befriendRemote(t, friend, a);
      const stranger = await registerUser(t);
      const forFriends = wallPost('<p>Лише для друзів</p>', 'followers');
      const forAll = wallPost('<p>Для всіх</p>', 'public');
      // Written on their wall by a third person there, for that person's
      // friends: kept here (someone here is their friend), yet read here by
      // nobody, as for posts of others on a wall here.
      const neighbourHere = await knownNeighbour();
      const reader = await registerUser(t);
      await befriendDirectly(reader, neighbourHere);
      const byThird = {
        ...wallPost('<p>Від сусіда, для його друзів</p>', 'followers'),
        author: {
          uri: a.neighbourId,
          handle: `@neighbour@${host()}`,
          name: 'Neighbour Person',
          type: 'person',
        },
      };
      a.serveWith('/people-api/people/remote/posts', (_url, signedBy) => ({
        items:
          signedBy === keyOf(friend) ? [forFriends, byThird, forAll] : [forAll],
        nextCursor: null,
      }));

      const theirs = await wall(remoteHandle(a), friend).expect(200);
      const items = theirs.body.items as {
        id: string;
        url: string;
        content: string;
        visibility: string;
      }[];
      expect(
        items.filter((p) => p.url !== byThird.uri).map((p) => p.content),
      ).toEqual([
        expect.stringContaining('Лише для друзів'),
        expect.stringContaining('Для всіх'),
      ]);
      const [third] = await db().query<{ id: string }[]>(
        'SELECT id FROM posts WHERE uri = $1',
        [byThird.uri],
      );
      expect(third).toBeDefined();
      for (const who of [friend, stranger]) {
        await http().get(`/api/v1/posts/${third.id}`).set(who.auth).expect(404);
      }
      const kept = items.find((p) => p.url === forFriends.uri)!;
      expect(kept.visibility).toBe('followers');
      // The friend reads it here: its page, and their feed.
      await http().get(`/api/v1/posts/${kept.id}`).set(friend.auth).expect(200);
      const friendFeed = await http()
        .get('/api/v1/feed')
        .set(friend.auth)
        .expect(200);
      expect(
        (friendFeed.body.items as { url: string }[]).map((p) => p.url),
      ).toContain(forFriends.uri);

      // Someone here who is not their friend: not on the wall, not by its
      // id, not in their feed.
      const strangers = await wall(remoteHandle(a), stranger).expect(200);
      expect(
        (strangers.body.items as { url: string }[]).map((p) => p.url),
      ).toEqual([forAll.uri]);
      await http()
        .get(`/api/v1/posts/${kept.id}`)
        .set(stranger.auth)
        .expect(404);
      const strangerFeed = await http()
        .get('/api/v1/feed')
        .set(stranger.auth)
        .expect(200);
      expect(
        (strangerFeed.body.items as { url: string }[]).map((p) => p.url),
      ).not.toContain(forFriends.uri);

      // Nor while their server is silent, when the wall shows what is kept.
      a.hang('/people-api/people/remote/posts');
      try {
        const silent = await wall(remoteHandle(a), stranger).expect(200);
        const urls = (silent.body.items as { url: string }[]).map((p) => p.url);
        expect(urls).toContain(forAll.uri);
        expect(urls).not.toContain(forFriends.uri);
        expect(urls).not.toContain(byThird.uri);
        const friendSilent = await wall(remoteHandle(a), friend).expect(200);
        const friendUrls = (friendSilent.body.items as { url: string }[]).map(
          (p) => p.url,
        );
        expect(friendUrls).toContain(forFriends.uri);
        expect(friendUrls).not.toContain(byThird.uri);
      } finally {
        a.unhang('/people-api/people/remote/posts');
      }
    }, 40_000);
  });

  describe('a friend’s posts for friends, once the friendship ends', () => {
    it('unfriending takes a relayed friends-only post from the ex-friend: wall, post page and feed', async () => {
      // A server of its own: its actor has no other friend here.
      const f = await RemoteServer.start();
      f.speaksPletyvo();
      try {
        const friend = await registerUser(t);
        await befriendRemote(t, friend, f);
        const forFriends = {
          ...wallPost('<p>Лише для друзів, поки дружимо</p>', 'followers'),
          uri: `${f.origin}/posts/${newId()}`,
          author: {
            uri: f.actorId,
            handle: remoteHandle(f),
            name: 'Remote Person',
            type: 'person',
          },
        };
        // Its server still answers it, as if it hadn't heard yet.
        f.serveWith('/people-api/people/remote/posts', () => ({
          items: [forFriends],
          nextCursor: null,
        }));
        const wallOf = async () =>
          (
            (await wall(remoteHandle(f), friend).expect(200)).body.items as {
              id: string;
              url: string;
            }[]
          ).map((post) => post.url);
        const feedOf = async () =>
          (
            (await http().get('/api/v1/feed').set(friend.auth).expect(200)).body
              .items as { url: string }[]
          ).map((post) => post.url);

        expect(await wallOf()).toEqual([forFriends.uri]);
        const [{ id }] = await db().query<{ id: string }[]>(
          'SELECT id FROM posts WHERE uri = $1',
          [forFriends.uri],
        );
        await http().get(`/api/v1/posts/${id}`).set(friend.auth).expect(200);
        expect(await feedOf()).toContain(forFriends.uri);

        await http()
          .delete(`/api/v1/friends/${encodeURIComponent(remoteHandle(f))}`)
          .set(friend.auth)
          .expect(204);

        // Nobody here is their friend now: forgotten, and not brought back.
        await until(async () => {
          const [row] = await db().query<{ gone: boolean }[]>(
            'SELECT deleted_at IS NOT NULL AS gone FROM posts WHERE id = $1',
            [id],
          );
          return row.gone;
        });
        expect(await wallOf()).toEqual([]);
        await http().get(`/api/v1/posts/${id}`).set(friend.auth).expect(404);
        expect(await feedOf()).not.toContain(forFriends.uri);
      } finally {
        await f.stop();
      }
    }, 30_000);
  });

  describe('shares on their wall', () => {
    /** The line a share's Note ends with, naming what it shares. */
    const reLine = (url: string) =>
      `<p class="quote-inline">RE: <a href="${url}">${url}</a></p>`;
    /** A share on the wall of A's own actor, as its server answers it. */
    const shareOf = (url: string, words = '') => ({
      ...wallPost(`${words}${reLine(url)}`, 'public'),
      quote: url,
    });
    const write = async (by: Person, content: string) =>
      (
        await http()
          .post('/api/v1/walls/me/posts')
          .set(by.auth)
          .send({ content, visibility: 'public' })
          .expect(201)
      ).body as { id: string; url: string };
    /** What is kept here of the post `uri`. */
    const keptAs = async (uri: string) => {
      const [row] = await db().query<
        { text: string; html: string; shared: string | null }[]
      >(
        `SELECT content_source AS text, content_html AS html,
                shared_post_id AS shared
           FROM posts WHERE uri = $1`,
        [uri],
      );
      return row;
    };

    it('keeps a share as ActivityPub brings it: of a post here, a share of it; of one elsewhere, its words and the line', async () => {
      const olena = await registerUser(t);
      const own = await write(olena, 'Варто поширити');
      const elsewhere = `${a.origin}/posts/${newId()}`;
      const worded = shareOf(own.url, '<p>Мої слова</p>');
      const wordless = shareOf(own.url);
      const ofElsewhere = shareOf(elsewhere, '<p>Про це</p>');
      a.serveWith('/people-api/people/remote/posts', () => ({
        items: [worded, wordless, ofElsewhere],
        nextCursor: null,
      }));

      const res = await wall(remoteHandle(a), olena).expect(200);
      const shown = (uri: string) =>
        (
          res.body.items as {
            url: string;
            content: string;
            share: { post: { id: string } | null } | null;
          }[]
        ).find((item) => item.url === uri);
      expect(shown(worded.uri)).toMatchObject({
        content: '<p>Мої слова</p>',
        share: { post: { id: own.id } },
      });
      expect(shown(wordless.uri)).toMatchObject({
        content: '',
        share: { post: { id: own.id } },
      });
      expect(shown(ofElsewhere.uri)).toMatchObject({ share: null });
      expect(await keptAs(ofElsewhere.uri)).toMatchObject({
        text: `Про це\n\nRE: ${elsewhere}`,
        shared: null,
      });
    });

    it('a share whose post can’t be had yet becomes one on a later view, and what it shares goes once its server hasn’t it', async () => {
      const olena = await registerUser(t);
      const id = newId();
      const uri = `${a.origin}/posts/${id}`;
      // Followed by nobody here.
      const author = person().uri;
      const note = {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: uri,
        type: 'Note',
        attributedTo: author,
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        content: '<p>Оригінал</p>',
        published: '2026-12-01T10:00:00Z',
      };
      const share = shareOf(uri, '<p>Гляньте</p>');
      let item: Record<string, unknown> = share;
      a.serveWith('/people-api/people/remote/posts', () => ({
        items: [item],
        nextCursor: null,
      }));
      const shown = async () =>
        (await wall(remoteHandle(a), olena).expect(200)).body.items[0] as {
          text: string;
          share: { post: { content: string } | null } | null;
        };
      a.serve(`/posts/${id}`, 503);
      expect(await shown()).toMatchObject({
        text: `Гляньте\n\nRE: ${uri}`,
        share: null,
      });
      a.serve(`/posts/${id}`, note);
      expect(await shown()).toMatchObject({
        text: 'Гляньте',
        share: { post: { content: '<p>Оригінал</p>' } },
      });

      // Deleted there; nobody here follows its author, so nobody was told.
      item = { ...share, contentHtml: '<p>Гляньте</p>', quote: undefined };
      a.serve(`/posts/${id}`, 503);
      expect((await shown()).share?.post).toBeTruthy();
      a.serve(`/posts/${id}`, 410);
      expect((await shown()).share).toEqual({ post: null });
    });

    it('a share whose post is had only later isn’t made over an edit that came meanwhile', async () => {
      const olena = await registerUser(t);
      const id = newId();
      const uri = `${a.origin}/posts/${id}`;
      const share = shareOf(uri, '<p>Гляньте</p>');
      a.serveWith('/people-api/people/remote/posts', () => ({
        items: [share],
        nextCursor: null,
      }));
      a.serve(`/posts/${id}`, 503);
      await wall(remoteHandle(a), olena).expect(200);
      // While its post is read, an Update that leaves the words.
      a.serveWith(`/posts/${id}`, async () => {
        await db().query(`UPDATE posts SET edited_at = now() WHERE uri = $1`, [
          share.uri,
        ]);
        return {
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: uri,
          type: 'Note',
          attributedTo: person().uri,
          to: ['https://www.w3.org/ns/activitystreams#Public'],
          content: '<p>Оригінал</p>',
        };
      });
      await wall(remoteHandle(a), olena).expect(200);
      expect(await keptAs(share.uri)).toMatchObject({
        text: `Гляньте\n\nRE: ${uri}`,
        shared: null,
      });
    });

    it('a share their server pushed keeps its text when their wall is relayed, even without its quote', async () => {
      const friend = await registerUser(t);
      await befriendRemote(t, friend, a);
      const own = await write(friend, 'Поширять звідти');
      const elsewhere = `${a.origin}/posts/${newId()}`;
      // As Pletyvo pushes a share: quoteUrl, and the line.
      const pushed = (url: string, words: string) => ({
        id: `${a.origin}/posts/${newId()}`,
        type: 'Note',
        attributedTo: a.actorId,
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: [a.followersId],
        content: `${words}${reLine(url)}`,
        quoteUrl: url,
        published: new Date(Date.now() - 60_000).toISOString(),
      });
      const ofOwn = pushed(own.url, '<p>Слова</p>');
      const ofOwnWordless = pushed(own.url, '');
      const ofElsewhere = pushed(elsewhere, '<p>Про це</p>');
      for (const note of [ofOwn, ofOwnWordless, ofElsewhere]) {
        expect(
          await deliver(t, a, '/inbox', {
            ...remoteActivity(a, 'Create', note),
            '@context': [
              'https://www.w3.org/ns/activitystreams',
              { quoteUrl: 'as:quoteUrl' },
            ],
          }),
        ).toBe(202);
      }
      await until(async () => {
        const rows = await Promise.all(
          [ofOwn, ofOwnWordless, ofElsewhere].map((note) => keptAs(note.id)),
        );
        return rows.every(Boolean);
      });
      const before = await Promise.all(
        [ofOwn, ofOwnWordless, ofElsewhere].map((note) => keptAs(note.id)),
      );
      expect(before).toEqual([
        { text: 'Слова', html: '<p>Слова</p>', shared: own.id },
        { text: '', html: '', shared: own.id },
        {
          text: `Про це\n\nRE: ${elsewhere}`,
          html: expect.stringContaining('RE: '),
          shared: null,
        },
      ]);
      const relayed = (
        note: ReturnType<typeof pushed>,
        changes: Record<string, unknown> = {},
      ) => ({
        ...wallPost(note.content, 'public'),
        uri: note.id,
        createdAt: note.published,
        quote: note.quoteUrl,
        ...changes,
      });
      const kept = async () =>
        Promise.all(
          [ofOwn, ofOwnWordless, ofElsewhere].map((note) => keptAs(note.id)),
        );

      // As their server answers a share: what its Note says.
      let items = [ofOwn, ofOwnWordless, ofElsewhere].map((note) =>
        relayed(note),
      );
      a.serveWith('/people-api/people/remote/posts', () => ({
        items,
        nextCursor: null,
      }));
      await wall(remoteHandle(a), friend).expect(200);
      expect(await kept()).toEqual(before);

      // Without the quote (what it shares gone there since, or an answer
      // that leaves it out): never blanked, never cut.
      items = [
        relayed(ofOwn, { contentHtml: '<p>Слова</p>', quote: undefined }),
        relayed(ofOwnWordless, {
          contentHtml: '<p>Поширений допис більше недоступний.</p>',
          quote: undefined,
        }),
        relayed(ofElsewhere, {
          contentHtml: '<p>Про це</p>',
          quote: undefined,
        }),
      ];
      await wall(remoteHandle(a), friend).expect(200);
      expect(await kept()).toEqual(before);
    }, 30_000);
  });

  describe('when their server is silent', () => {
    it('a silent server shows the public document only', async () => {
      const silent = await RemoteServer.start();
      silent.speaksPletyvo();
      const at = (path: string) => ({
        url: `${silent.origin}${path}`,
        smallUrl: `${silent.origin}${path}`,
        width: 40,
        height: 30,
        alt: null,
      });
      silent.serveBytes('/media/cover.png', await picture());
      silent.serveBytes('/media/public-cover.png', await picture());
      const make = (
        name: string,
        document: Record<string, unknown>,
        cover: string,
      ) => {
        const uri = `${silent.origin}/users/${name}`;
        silent.webFinger(name, uri);
        silent.serve(
          `/users/${name}`,
          silent.personAt(`/users/${name}`, {
            preferredUsername: name,
            name: 'Тихий',
            summary: '<p>Публічне про мене</p>',
            ...document,
          }),
        );
        silent.serveWith(`/people-api/people/${name}`, () => ({
          ...card(name, uri),
          handle: `@${name}@${new URL(silent.origin).host}`,
          appearance: {
            accent: 'oak',
            coverPattern: 'stripes',
            layout: { sections: ['about', 'music'] },
            avatar: null,
            cover: at(cover),
          },
        }));
        return `@${name}@${new URL(silent.origin).host}`;
      };
      // Their document has no cover; the one their server showed a viewer
      // here is never shown while it is silent.
      const hidden = make('tykhyi', {}, '/media/cover.png');
      // Their document has the same cover: it may show.
      const open = make(
        'vidkrytyi',
        {
          image: {
            type: 'Image',
            url: `${silent.origin}/media/public-cover.png`,
          },
        },
        '/media/public-cover.png',
      );
      const olena = await registerUser(t);
      try {
        for (const handle of [hidden, open]) {
          const res = await profile(handle, olena).expect(200);
          expect(res.body.appearance.cover).not.toBeNull();
          expect(res.body.music).toBe('Океан Ельзи');
        }
        silent.hang('/people-api/people/tykhyi');
        silent.hang('/people-api/people/vidkrytyi');

        const res = await profile(hidden, olena).expect(200);
        expect(res.body).toMatchObject({
          handle: hidden,
          displayName: 'Тихий',
          summary: 'Публічне про мене',
          links: [],
          location: null,
          music: null,
          quote: null,
          counts: {
            posts: 0,
            groups: 0,
            friends: 0,
            stickerPacks: 0,
            photos: 0,
          },
          isOwner: false,
          unreachable: true,
        });
        expect(res.body.appearance.cover).toBeNull();
        expect(res.body.birthDate).toBeUndefined();

        const shown = await profile(open, olena).expect(200);
        expect(shown.body.unreachable).toBe(true);
        expect(shown.body.appearance.cover.url.startsWith(base())).toBe(true);
      } finally {
        await silent.stop();
      }
    }, 40_000);

    it('a wrong-shaped answer counts as silence', async () => {
      const p = person();
      a.serveWith(`/people-api/people/${p.name}`, () => ({ name: 42 }));
      const olena = await registerUser(t);
      const res = await profile(p.handle, olena).expect(200);
      expect(res.body).toMatchObject({
        displayName: 'Оксана',
        summary: 'Про мене з документа',
        music: null,
        unreachable: true,
      });
    });
  });

  describe('servers that don’t answer for their people', () => {
    it('a server without profiles shows the basics', async () => {
      const old = await RemoteServer.start();
      old.speaksPletyvo({ profiles: false });
      const uri = `${old.origin}/users/stara`;
      old.webFinger('stara', uri);
      old.serve(
        '/users/stara',
        old.personAt('/users/stara', {
          preferredUsername: 'stara',
          name: 'Стара',
          summary: '<p>Біо</p>',
        }),
      );
      try {
        const olena = await registerUser(t);
        const handle = `@stara@${new URL(old.origin).host}`;
        const res = await profile(handle, olena).expect(200);
        expect(res.body).toMatchObject({
          handle,
          url: uri,
          displayName: 'Стара',
          summary: 'Біо',
          music: null,
          counts: {
            posts: 0,
            groups: 0,
            friends: 0,
            stickerPacks: 0,
            photos: 0,
          },
          elsewhere: true,
        });
        expect(res.body.unreachable).toBeUndefined();
        expect(res.body.appearance.cover).toBeNull();
        // Nothing asked of the API it doesn't have.
        expect(old.gets.some((g) => g.path.startsWith('/people-api'))).toBe(
          false,
        );
        await wall(handle, olena).expect(200);
        // Nor their albums: none are shown.
        const list = await albums(handle, olena).expect(200);
        expect(list.body).toMatchObject({
          items: [],
          fromPosts: { photoCount: 0, previews: [] },
          recent: [],
          canCreate: false,
        });
        const page = await photos(handle, olena).expect(200);
        expect(page.body).toEqual({ items: [], nextCursor: null });
        expect(old.gets.some((g) => g.path.startsWith('/people-api'))).toBe(
          false,
        );
      } finally {
        await old.stop();
      }
    });

    it('looks nobody up for a wall on a server without groups or profiles', async () => {
      const old = await RemoteServer.start();
      old.speaksPletyvo({ groupMembers: false, profiles: false });
      try {
        const olena = await registerUser(t);
        const handle = `@nobody@${new URL(old.origin).host}`;
        const res = await wall(handle, olena).expect(404);
        expect(res.body.errorCode).toBe('WALL_NOT_FOUND');
        expect(
          old.gets.some((g) => g.path.startsWith('/.well-known/webfinger')),
        ).toBe(false);
      } finally {
        await old.stop();
      }
    });
  });

  describe('albums and photos', () => {
    it('lists a remote person’s albums with copied covers', async () => {
      const p = person();
      const [coverPath] = await servePictures(1);
      const [first, second] = [newId(), newId()];
      a.serveWith(`/people-api/people/${p.name}/albums`, () => ({
        items: [
          remoteAlbum(first, { cover: image(coverPath), photoCount: 2 }),
          remoteAlbum(second, { title: 'Порожній', description: null }),
        ],
        fromPosts: { photoCount: 3 },
      }));
      const olena = await registerUser(t);

      const res = await albums(p.handle, olena).expect(200);
      expect(res.body).toMatchObject({
        items: [
          { title: 'Карпати', description: 'Літо 2026', photoCount: 2 },
          {
            title: 'Порожній',
            description: null,
            photoCount: 0,
            cover: null,
            previews: [],
          },
        ],
        fromPosts: { photoCount: 3, previews: [] },
        recent: [],
        canCreate: false,
      });
      const [kept] = res.body.items as {
        id: string;
        cover: { url: string };
        previews: unknown[];
      }[];
      // Its id here, not the one on their server.
      expect([first, second]).not.toContain(kept.id);
      // A copy here: the browser never asks their server.
      expect(kept.cover.url.startsWith(base())).toBe(true);
      expect(kept.previews).toEqual([kept.cover]);
      await http().get(new URL(kept.cover.url).pathname).expect(200);
      const asks = a.gets.filter(
        (g) => g.path === `/people-api/people/${p.name}/albums`,
      );
      expect(asks.at(-1)?.signedBy).toBe(keyOf(olena));

      // Kept by their id there: the same albums here, the cover copied once.
      const again = await albums(p.handle, olena).expect(200);
      expect(again.body.items.map((item: { id: string }) => item.id)).toEqual(
        res.body.items.map((item: { id: string }) => item.id),
      );
      expect(again.body.items[0].cover.url).toBe(kept.cover.url);
      expect(asked(coverPath)).toBe(1);
    });

    it('opens an album with its photos', async () => {
      const p = person();
      const paths = await servePictures(2);
      const id = newId();
      const listed = remoteAlbum(id, { cover: image(paths[1]), photoCount: 2 });
      a.serveWith(`/people-api/people/${p.name}/albums`, () => ({
        items: [listed],
        fromPosts: { photoCount: 0 },
      }));
      const shown = [remotePhoto(paths[0], 'Світанок'), remotePhoto(paths[1])];
      a.serveWith(`/people-api/albums/${id}`, () => ({
        ...listed,
        photos: shown,
      }));
      const olena = await registerUser(t);
      const list = await albums(p.handle, olena).expect(200);
      const here = list.body.items[0].id as string;

      const res = await album(here, olena).expect(200);
      expect(res.body).toMatchObject({
        id: here,
        title: 'Карпати',
        description: 'Літо 2026',
        photoCount: 2,
        owner: { username: p.handle, handle: p.handle, displayName: 'Оксана' },
        isOwner: false,
        coverChosen: false,
        photos: [{ caption: 'Світанок' }, { caption: null }],
      });
      const ids = (
        res.body.photos as { image: { id: string; url: string } }[]
      ).map((photo) => {
        expect(photo.image.url.startsWith(base())).toBe(true);
        return photo.image.id;
      });
      // Their cover is the copy of its photo, as in the list.
      expect(res.body.cover.id).toBe(ids[1]);
      expect(res.body.cover.url).toBe(list.body.items[0].cover.url);
      const asks = a.gets.filter((g) => g.path === `/people-api/albums/${id}`);
      expect(asks.at(-1)?.signedBy).toBe(keyOf(olena));

      // Copied once.
      const again = await album(here, olena).expect(200);
      expect(
        (again.body.photos as { image: { id: string } }[]).map(
          (photo) => photo.image.id,
        ),
      ).toEqual(ids);
      for (const path of paths) expect(asked(path)).toBe(1);
    });

    it('an album the server stops listing is gone on the next view, and its photos are unattached', async () => {
      const p = person();
      const paths = await servePictures(3);
      const [gone, stays] = [newId(), newId()];
      let staysPhotos = [remotePhoto(paths[1]), remotePhoto(paths[2])];
      let listed = [
        remoteAlbum(gone, { photoCount: 1 }),
        remoteAlbum(stays, { title: 'Лишається', photoCount: 2 }),
      ];
      a.serveWith(`/people-api/people/${p.name}/albums`, () => ({
        items: listed,
        fromPosts: { photoCount: 0 },
      }));
      a.serveWith(`/people-api/albums/${gone}`, () => ({
        ...remoteAlbum(gone, { photoCount: 1 }),
        photos: [remotePhoto(paths[0])],
      }));
      a.serveWith(`/people-api/albums/${stays}`, () => ({
        ...remoteAlbum(stays, {
          title: 'Лишається',
          photoCount: staysPhotos.length,
        }),
        photos: staysPhotos,
      }));
      const olena = await registerUser(t);
      const list = await albums(p.handle, olena).expect(200);
      const [goneHere, staysHere] = (list.body.items as { id: string }[]).map(
        (item) => item.id,
      );
      const goneView = await album(goneHere, olena).expect(200);
      const staysView = await album(staysHere, olena).expect(200);
      const idOf = (view: typeof goneView, n: number) =>
        view.body.photos[n].image.id as string;
      const removed = [idOf(goneView, 0), idOf(staysView, 0)];
      const left = idOf(staysView, 1);

      listed = [listed[1]];
      staysPhotos = [staysPhotos[1]];
      const later = await albums(p.handle, olena).expect(200);
      expect(
        (later.body.items as { id: string }[]).map((item) => item.id),
      ).toEqual([staysHere]);
      const before = asked(`/people-api/albums/${gone}`);
      const missing = await album(goneHere, olena).expect(404);
      expect(missing.body.errorCode).toBe('ALBUM_NOT_FOUND');
      expect(asked(`/people-api/albums/${gone}`)).toBe(before);
      const reopened = await album(staysHere, olena).expect(200);
      expect(
        (reopened.body.photos as { image: { id: string } }[]).map(
          (photo) => photo.image.id,
        ),
      ).toEqual([left]);

      // Attached nowhere now: the media cleanup deletes them, and only them.
      await db().query(
        `UPDATE media SET created_at = now() - interval '2 days' WHERE id = ANY($1)`,
        [[...removed, left]],
      );
      await t.app.get(MediaCleanup).run();
      const stored = await db().query<{ id: string }[]>(
        'SELECT id FROM media WHERE id = ANY($1)',
        [[...removed, left]],
      );
      expect(stored.map((row) => row.id)).toEqual([left]);
    });

    it('albums answer 502 while the server is silent, even when kept', async () => {
      const p = person();
      const id = newId();
      const listed = remoteAlbum(id);
      a.serveWith(`/people-api/people/${p.name}/albums`, () => ({
        items: [listed],
        fromPosts: { photoCount: 0 },
      }));
      a.serveWith(`/people-api/albums/${id}`, () => ({
        ...listed,
        photos: [],
      }));
      a.serveWith(`/people-api/people/${p.name}/photos`, () => ({
        items: [],
        nextCursor: null,
      }));
      const olena = await registerUser(t);
      const list = await albums(p.handle, olena).expect(200);
      const here = list.body.items[0].id as string;
      await album(here, olena).expect(200);
      await photos(p.handle, olena).expect(200);

      // Silence.
      a.hang(`/people-api/people/${p.name}/albums`);
      try {
        const silent = await albums(p.handle, olena).expect(502);
        expect(silent.body.errorCode).toBe('REMOTE_SERVER_UNREACHABLE');
      } finally {
        a.unhang(`/people-api/people/${p.name}/albums`);
      }
      // A wrong-shaped answer.
      a.serveWith(`/people-api/albums/${id}`, () => ({ title: 42 }));
      const wrong = await album(here, olena)
        .set('Accept-Language', 'en')
        .expect(502);
      expect(wrong.body.errorCode).toBe('REMOTE_SERVER_UNREACHABLE');
      // Saying which server, in the person's language.
      expect(wrong.body.message).toBe(`Can't reach ${host()} right now.`);
      const inUkrainian = await album(here, olena)
        .set('Accept-Language', 'uk')
        .expect(502);
      expect(inUkrainian.body.message).toBe(`${host()} зараз недоступний.`);
      // Not JSON at all.
      a.serveBytes(
        `/people-api/people/${p.name}/photos`,
        new TextEncoder().encode('<html>Gateway</html>'),
      );
      const garbage = await photos(p.handle, olena).expect(502);
      expect(garbage.body.errorCode).toBe('REMOTE_SERVER_UNREACHABLE');
    }, 30_000);

    it('a local person can’t change a remote album', async () => {
      const p = person();
      const [path] = await servePictures(1);
      const id = newId();
      const listed = remoteAlbum(id, { photoCount: 1 });
      a.serveWith(`/people-api/people/${p.name}/albums`, () => ({
        items: [listed],
        fromPosts: { photoCount: 0 },
      }));
      a.serveWith(`/people-api/albums/${id}`, () => ({
        ...listed,
        photos: [remotePhoto(path)],
      }));
      const olena = await registerUser(t);
      const list = await albums(p.handle, olena).expect(200);
      const here = list.body.items[0].id as string;
      const view = await album(here, olena).expect(200);
      const photoId = view.body.photos[0].image.id as string;
      const upload = await http()
        .post('/api/v1/media')
        .set(olena.auth)
        .field('kind', 'post_image')
        .attach('file', await picture(), 'photo.png')
        .expect(201);

      const refused = [
        http()
          .post(`/api/v1/albums/${here}/photos`)
          .send({ mediaIds: [upload.body.id] }),
        http().patch(`/api/v1/albums/${here}`).send({ title: 'Моє' }),
        http()
          .patch(`/api/v1/albums/${here}/photos/${photoId}`)
          .send({ caption: 'Моє' }),
        http().delete(`/api/v1/albums/${here}/photos/${photoId}`),
        http().delete(`/api/v1/albums/${here}`),
      ];
      for (const req of refused) {
        const res = await req.set(olena.auth).expect(404);
        expect(res.body.errorCode).toBe('ALBUM_NOT_FOUND');
      }
      const [row] = await db().query<{ title: string; photos: string }[]>(
        `SELECT title, (SELECT count(*) FROM album_photos WHERE album_id = $1) AS photos
           FROM photo_albums WHERE id = $1`,
        [here],
      );
      expect(row).toEqual({ title: 'Карпати', photos: '1' });
    });

    it('photos from posts are the pictures of the posts kept here', async () => {
      const p = person();
      const [path] = await servePictures(1);
      const withPicture = postBy(p, '<p>З фото</p>', [image(path)]);
      const plain = postBy(p, '<p>Без фото</p>');
      a.serveWith(`/people-api/people/${p.name}/posts`, () => ({
        items: [plain, withPicture],
        nextCursor: null,
      }));
      a.serveWith(`/people-api/people/${p.name}/photos`, () => ({
        items: [
          {
            postUri: withPicture.uri,
            image: image(path),
            createdAt: withPicture.createdAt,
          },
        ],
        nextCursor: null,
      }));
      const olena = await registerUser(t);

      const res = await photos(p.handle, olena).expect(200);
      expect(res.body.nextCursor).toBeNull();
      expect(res.body.items).toHaveLength(1);
      const [photo] = res.body.items as {
        postId: string;
        image: { id: string; url: string };
      }[];
      expect(photo.image.url.startsWith(base())).toBe(true);
      // The picture of the post kept here, whose page opens here.
      const post = await http()
        .get(`/api/v1/posts/${photo.postId}`)
        .set(olena.auth)
        .expect(200);
      expect(post.body.url).toBe(withPicture.uri);
      expect(post.body.media[0].id).toBe(photo.image.id);
      expect(asked(path)).toBe(1);

      // Kept now: their wall isn't asked for it again, and the albums
      // page shows it from posts.
      const walls = () =>
        a.gets.filter((g) =>
          g.path.startsWith(`/people-api/people/${p.name}/posts`),
        ).length;
      const before = walls();
      const again = await photos(p.handle, olena).expect(200);
      expect(again.body.items).toEqual(res.body.items);
      expect(walls()).toBe(before);
      a.serveWith(`/people-api/people/${p.name}/albums`, () => ({
        items: [],
        fromPosts: { photoCount: 1 },
      }));
      const list = await albums(p.handle, olena).expect(200);
      expect(list.body.fromPosts).toMatchObject({ photoCount: 1 });
      expect(
        (list.body.fromPosts.previews as { id: string }[]).map((i) => i.id),
      ).toEqual([photo.image.id]);
    });

    it('answers a page of photos from what is kept when a later page of the wall doesn’t come', async () => {
      const p = person();
      const [first, second] = await servePictures(2);
      const found = postBy(p, '<p>На першій сторінці</p>', [image(first)]);
      const further = postBy(p, '<p>Далі</p>', [image(second)]);
      // The first page of their wall names one of the two; the next never
      // comes.
      a.serveWith(`/people-api/people/${p.name}/posts`, (url) =>
        url.searchParams.get('cursor')
          ? new Promise<object>(() => undefined)
          : { items: [found], nextCursor: newId() },
      );
      a.serveWith(`/people-api/people/${p.name}/photos`, () => ({
        items: [found, further].map((post, n) => ({
          postUri: post.uri,
          image: image([first, second][n]),
          createdAt: post.createdAt,
        })),
        nextCursor: null,
      }));
      const olena = await registerUser(t);

      const started = Date.now();
      const res = await photos(p.handle, olena).expect(200);
      // Within the request's time: no more than its budget waits for it.
      expect(Date.now() - started).toBeLessThan(12_000);
      expect(res.body.items).toHaveLength(1);
      const post = await http()
        .get(`/api/v1/posts/${res.body.items[0].postId}`)
        .set(olena.auth)
        .expect(200);
      expect(post.body.url).toBe(found.uri);
    }, 30_000);
  });

  describe('likes and comments, as their server counts them', () => {
    /** What A counts of a post for whoever asks (their key id); null leaves it out. */
    const counted = new Map<
      string,
      (signedBy: string | null) => {
        likes: number;
        comments: number;
        liked: boolean;
        commentsFromAskingServer?: number;
      } | null
    >();
    /**
     * The comments A shows under a post to whoever asks, newest first: a
     * page of them (`?cursor=`), or all of them on one.
     */
    const listed = new Map<
      string,
      (
        signedBy: string | null,
        cursor: string | null,
      ) => object[] | { items: object[]; nextCursor: string | null }
    >();
    const stateAsks = () =>
      a.sent.filter((r) => r.path === '/group-members-api/posts/state');
    const commentAsks = () =>
      a.gets.filter((g) =>
        g.path.startsWith('/group-members-api/posts/comments'),
      );

    beforeAll(() => {
      a.answer(
        'POST',
        '/group-members-api/posts/state',
        (_url, body, signedBy) => ({
          status: 200,
          body: {
            items: (body as { uris: string[] }).uris.flatMap((uri) => {
              const state = counted.get(uri)?.(signedBy);
              return state ? [{ uri, ...state }] : [];
            }),
          },
        }),
      );
      a.serveWith('/group-members-api/posts/comments', (url, signedBy) => {
        const found = listed.get(url.searchParams.get('uri')!)?.(
          signedBy,
          url.searchParams.get('cursor'),
        );
        return Array.isArray(found) || !found
          ? { items: found ?? [], nextCursor: null }
          : found;
      });
      // Answered, so a request that should never come is seen (`sent`).
      for (const method of ['PUT', 'DELETE'] as const)
        a.answer(method, '/group-members-api/posts/like', () => ({
          status: 200,
          body: { likes: 0, liked: method === 'PUT' },
        }));
      a.answer('POST', '/group-members-api/posts/comments', () => ({
        status: 404,
        body: { errorCode: 'POST_NOT_FOUND' },
      }));
    });

    /** A comment on A under `postUri`, by `author` (A's own actor unless given). */
    const remoteComment = (
      postUri: string,
      content: string,
      changes: Record<string, unknown> = {},
    ) => ({
      uri: `${a.origin}/comments/${newId()}`,
      postUri,
      author: {
        uri: a.actorId,
        handle: remoteHandle(a),
        name: 'Remote Person',
        type: 'person',
      },
      contentHtml: `<p>${content}</p>`,
      media: [],
      likes: 0,
      liked: false,
      createdAt: new Date(Date.now() - 30_000).toISOString(),
      editedAt: null,
      mine: false,
      ...changes,
    });

    /** The posts of the wall of A's own actor as `who` sees them here, by uri. */
    const wallOf = async (who: Person) =>
      new Map(
        (
          (await wall(remoteHandle(a), who).expect(200)).body.items as {
            id: string;
            url: string;
            likes: { count: number; liked: boolean };
            comments: number;
          }[]
        ).map((post) => [post.url, post]),
      );
    const postOf = async (who: Person, id: string) =>
      (await http().get(`/api/v1/posts/${id}`).set(who.auth).expect(200))
        .body as { likes: { count: number; liked: boolean }; comments: number };
    const commentsOf = (who: Person, id: string) =>
      http().get(`/api/v1/posts/${id}/comments`).set(who.auth);

    it('a relayed person post shows the likes and comments its server counts', async () => {
      const friend = await registerUser(t);
      await befriendRemote(t, friend, a);
      const stranger = await registerUser(t);
      const forAll = wallPost('<p>Порахуйте мене</p>', 'public');
      const forFriends = wallPost('<p>Порахуйте мене, друзі</p>', 'followers');
      a.serveWith('/people-api/people/remote/posts', (_url, signedBy) => ({
        items: signedBy === keyOf(friend) ? [forFriends, forAll] : [forAll],
        nextCursor: null,
      }));
      counted.set(forAll.uri, (signedBy) =>
        signedBy === keyOf(friend)
          ? { likes: 7, comments: 3, liked: false }
          : { likes: 4, comments: 1, liked: false },
      );
      counted.set(forFriends.uri, (signedBy) =>
        signedBy === keyOf(friend)
          ? { likes: 2, comments: 5, liked: false }
          : null,
      );

      const before = stateAsks().length;
      const theirs = await wallOf(friend);
      expect(theirs.get(forAll.uri)).toMatchObject({
        likes: { count: 7, liked: false },
        comments: 3,
      });
      expect(theirs.get(forFriends.uri)).toMatchObject({
        likes: { count: 2, liked: false },
        comments: 5,
      });
      // Asked once for the page, in the friend's name.
      const asks = stateAsks().slice(before);
      expect(asks).toHaveLength(1);
      expect(asks[0].signedBy).toBe(keyOf(friend));
      expect((asks[0].body as { uris: string[] }).uris.sort()).toEqual(
        [forAll.uri, forFriends.uri].sort(),
      );
      const forAllId = theirs.get(forAll.uri)!.id;
      expect(await postOf(friend, forAllId)).toMatchObject({
        likes: { count: 7 },
        comments: 3,
      });

      // Someone else here: what their server counts for them, asked in
      // their name; never the friend's counts, nor the post for friends.
      const strangers = await wallOf(stranger);
      expect([...strangers.keys()]).toEqual([forAll.uri]);
      expect(strangers.get(forAll.uri)).toMatchObject({
        likes: { count: 4, liked: false },
        comments: 1,
      });
      expect(stateAsks().at(-1)?.signedBy).toBe(keyOf(stranger));
      expect(await postOf(stranger, forAllId)).toMatchObject({
        likes: { count: 4 },
        comments: 1,
      });
      await http()
        .get(`/api/v1/posts/${theirs.get(forFriends.uri)!.id}`)
        .set(stranger.auth)
        .expect(404);

      // Left out by their server: what is kept here.
      counted.set(forAll.uri, () => null);
      expect(await postOf(stranger, forAllId)).toMatchObject({
        likes: { count: 0, liked: false },
        comments: 0,
      });
    }, 30_000);

    it('its comments page comes from its server', async () => {
      const friend = await registerUser(t);
      await befriendRemote(t, friend, a);
      const stranger = await registerUser(t);
      const forFriends = wallPost('<p>Обговорімо, друзі</p>', 'followers');
      const forAll = wallPost('<p>Обговорімо всі</p>', 'public');
      a.serveWith('/people-api/people/remote/posts', (_url, signedBy) => ({
        items: signedBy === keyOf(friend) ? [forFriends, forAll] : [forAll],
        nextCursor: null,
      }));
      const kept = await wallOf(friend);
      const forFriendsId = kept.get(forFriends.uri)!.id;
      const forAllId = kept.get(forAll.uri)!.id;
      // The friend's own comment, written here: over ActivityPub to their
      // server, which lists it then.
      const own = await http()
        .post(`/api/v1/posts/${forFriendsId}/comments`)
        .set(friend.auth)
        .send({ content: 'Мій коментар' })
        .expect(201);
      const [{ uri: ownUri }] = await db().query<{ uri: string }[]>(
        'SELECT uri FROM posts WHERE id = $1',
        [own.body.id],
      );
      const byAuthor = remoteComment(forFriends.uri, 'Від автора', {
        likes: 2,
      });
      const ownThere = remoteComment(forFriends.uri, 'Як його бачать там', {
        uri: ownUri,
        author: {
          uri: actorUri(t, friend),
          handle: `@${friend.account.username}@here`,
          name: null,
          type: 'person',
        },
        likes: 1,
        createdAt: new Date().toISOString(),
        mine: true,
      });
      // Words their server may not put in the mouth of someone here, or of
      // a third server; never kept.
      const forged = remoteComment(forFriends.uri, 'Підробка', {
        author: {
          uri: actorUri(t, stranger),
          handle: '@stranger@here',
          name: null,
          type: 'person',
        },
      });
      const elsewhere = remoteComment(forFriends.uri, 'З третього сервера', {
        uri: 'https://third.example/notes/1',
        author: {
          uri: 'https://third.example/users/olha',
          handle: '@olha@third.example',
          name: 'Ольга',
          type: 'person',
        },
      });
      listed.set(forFriends.uri, (signedBy) =>
        signedBy === keyOf(friend)
          ? [ownThere, byAuthor, forged, elsewhere]
          : [],
      );

      const res = await commentsOf(friend, forFriendsId).expect(200);
      const items = res.body.items as {
        id: string;
        content: string;
        likes: { count: number; liked: boolean };
        author: { handle: string };
        permissions: { edit: boolean };
      }[];
      expect(items.map((c) => c.content)).toEqual([
        expect.stringContaining('Мій коментар'),
        expect.stringContaining('Від автора'),
      ]);
      // Their own, as written here, theirs to edit here.
      expect(items[0]).toMatchObject({
        id: own.body.id,
        likes: { count: 1, liked: false },
        permissions: { edit: true },
      });
      expect(items[1]).toMatchObject({
        author: { handle: remoteHandle(a) },
        likes: { count: 2, liked: false },
        permissions: { edit: false },
      });
      // Asked in the friend's name, for that post.
      const ask = commentAsks().at(-1)!;
      expect(ask.signedBy).toBe(keyOf(friend));
      expect(new URL(ask.path, a.origin).searchParams.get('uri')).toBe(
        forFriends.uri,
      );
      expect(
        await db().query(
          `SELECT 1 FROM posts WHERE content_source IN ('Підробка', 'З третього сервера')`,
        ),
      ).toEqual([]);

      // Kept under the post for friends: whoever may not read it reads
      // none of it.
      const [keptComment] = await db().query<
        { id: string; visibility: string }[]
      >('SELECT id, visibility FROM posts WHERE uri = $1', [byAuthor.uri]);
      expect(keptComment.visibility).toBe('followers');
      const asked = commentAsks().length;
      await commentsOf(stranger, forFriendsId).expect(404);
      await http()
        .get(`/api/v1/posts/${keptComment.id}`)
        .set(stranger.auth)
        .expect(404);
      expect(commentAsks().length).toBe(asked);

      // A post for everyone: each asked in their own name.
      const byAuthorOnPublic = remoteComment(
        forAll.uri,
        'Для друзів у відповідь',
      );
      listed.set(forAll.uri, (signedBy) =>
        signedBy === keyOf(friend) ? [byAuthorOnPublic] : [],
      );
      const friendsPage = await commentsOf(friend, forAllId).expect(200);
      expect(friendsPage.body.items).toHaveLength(1);
      const strangersPage = await commentsOf(stranger, forAllId).expect(200);
      expect(strangersPage.body.items).toEqual([]);
      expect(commentAsks().at(-1)?.signedBy).toBe(keyOf(stranger));

      // Liking a comment there answers its count there, with this like,
      // as its page shows it then; the Like goes over ActivityPub.
      const liked = await http()
        .put(`/api/v1/posts/${keptComment.id}/like`)
        .set(friend.auth)
        .expect(200);
      expect(liked.body).toEqual({ count: 3, liked: true });
      await a.waitFor(
        (activity) =>
          activity.type === 'Like' &&
          activity.actor === actorUri(t, friend) &&
          activity.object === byAuthor.uri,
      );
      const page = await commentsOf(friend, forFriendsId).expect(200);
      expect(
        (page.body.items as { id: string; likes: object }[]).find(
          (c) => c.id === keptComment.id,
        )?.likes,
      ).toEqual({ count: 3, liked: true });
      const unliked = await http()
        .delete(`/api/v1/posts/${keptComment.id}/like`)
        .set(friend.auth)
        .expect(200);
      expect(unliked.body).toEqual({ count: 2, liked: false });

      // While their server is silent: what is kept here, as before.
      a.hang('/group-members-api/posts/comments');
      try {
        const silent = await commentsOf(friend, forFriendsId).expect(200);
        expect(
          (silent.body.items as { content: string }[]).map((c) => c.content),
        ).toEqual([
          expect.stringContaining('Мій коментар'),
          expect.stringContaining('Від автора'),
        ]);
        await commentsOf(stranger, forFriendsId).expect(404);
      } finally {
        a.unhang('/group-members-api/posts/comments');
      }
    }, 40_000);

    it('shows a comment’s reactions as its server counts them, with those of people here as given here', async () => {
      const olena = await registerUser(t);
      const post = wallPost('<p>Реагуйте</p>', 'public');
      a.serveWith('/people-api/people/remote/posts', () => ({
        items: [post],
        nextCursor: null,
      }));
      const { id } = (await wallOf(olena)).get(post.uri)!;
      const there = [
        { emoji: '🔥', count: 2, mine: false },
        { emoji: '👍', count: 1, mine: false },
      ];
      const counted = (list: typeof there, here: string[] = []) =>
        list.map((one) => ({
          ...one,
          fromAskingServer: here.includes(one.emoji) ? 1 : 0,
        }));
      const item = {
        ...remoteComment(post.uri, 'Від автора'),
        reactions: counted(there),
      };
      listed.set(post.uri, () => [item]);
      a.serveWith('/group-members-api/comments/reactions', () => ({
        reactions: item.reactions,
        items: [
          { actor: item.author, emoji: '🔥' },
          // She gave no such thing.
          {
            actor: { ...item.author, uri: actorUri(t, olena) },
            emoji: '🤮',
          },
        ],
        nextCursor: null,
      }));
      const shown = async () =>
        (await commentsOf(olena, id).expect(200)).body.items[0] as {
          id: string;
          reactions: { items: object[] };
        };
      const { id: commentId, reactions } = await shown();
      expect(reactions.items).toEqual(there);
      const url = `/api/v1/posts/${commentId}/reaction`;
      const after = [
        { emoji: '🔥', count: 2, mine: false },
        { emoji: '👍', count: 2, mine: true },
      ];
      const res = await http()
        .put(url)
        .set(olena.auth)
        .send({ emoji: '👍' })
        .expect(200);
      expect(res.body.items).toEqual(after);
      expect((await shown()).reactions.items).toEqual(after);
      const who = async () =>
        (
          (await http().get(`${url}s`).set(olena.auth).expect(200)).body
            .items as { emoji: string }[]
        ).map((one) => one.emoji);
      expect(await who()).toEqual(['👍', '🔥']);
      // There too by now, then taken back here.
      item.reactions = counted(after, ['👍']);
      expect((await shown()).reactions.items).toEqual(after);
      const back = await http().delete(url).set(olena.auth).expect(200);
      expect(back.body.items).toEqual(there);
      expect(await who()).toEqual(['🔥']);

      // A neighbour's, never sent there: Olena sees it, and them.
      item.reactions = counted(there);
      const taras = await registerUser(t);
      await http().put(url).set(taras.auth).send({ emoji: '😮' }).expect(200);
      expect((await shown()).reactions.items).toEqual([
        ...there,
        { emoji: '😮', count: 1, mine: false },
      ]);
      expect(await who()).toEqual(['😮', '🔥']);
      // A page of people here goes on with the rest.
      const page = await http()
        .get(`${url}s`)
        .query({ limit: 1 })
        .set(olena.auth)
        .expect(200);
      expect(page.body.items).toMatchObject([{ emoji: '😮' }]);
      const next = await http()
        .get(`${url}s`)
        .query({ limit: 1, cursor: page.body.nextCursor })
        .set(olena.auth)
        .expect(200);
      expect(next.body.items).toMatchObject([{ emoji: '🔥' }]);

      // Its server doesn't say: the answer says it lacks its people.
      a.serveWith('/group-members-api/comments/reactions', () => 503);
      const partial = await http()
        .put(url)
        .set(olena.auth)
        .send({ emoji: '👍' })
        .expect(200);
      expect(partial.body.partial).toBe(true);
      // Nor who reacted: after a page of people here, an error, not the end.
      const mine = await http()
        .get(`${url}s`)
        .query({ limit: 2 })
        .set(olena.auth)
        .expect(200);
      expect(mine.body.items).toHaveLength(2);
      const rest = () =>
        http()
          .get(`${url}s`)
          .query({ limit: 2, cursor: mine.body.nextCursor })
          .set(olena.auth);
      await rest().expect(502);
      // An older server has none to give: the list ends.
      a.serveWith(
        '/group-members-api/comments/reactions',
        () =>
          new Reply(404, {
            statusCode: 404,
            errorCode: 'NOT_FOUND',
            message: 'No',
          }),
      );
      expect((await rest().expect(200)).body).toEqual({
        items: [],
        nextCursor: null,
      });
    });

    it('shows a comment written here before their server lists it, counted once', async () => {
      const olena = await registerUser(t);
      const neighbour = await registerUser(t);
      const post = wallPost('<p>Що скажете?</p>', 'public');
      a.serveWith('/people-api/people/remote/posts', () => ({
        items: [post],
        nextCursor: null,
      }));
      const id = (await wallOf(olena)).get(post.uri)!.id;
      const byAuthor = remoteComment(post.uri, 'Від автора');
      listed.set(post.uri, () => [byAuthor]);
      counted.set(post.uri, () => ({
        likes: 0,
        comments: 1,
        liked: false,
        commentsFromAskingServer: 0,
      }));
      type Listed = {
        id: string;
        content: string;
        permissions: { edit: boolean; delete: boolean };
      }[];
      const contents = async (who: Person) =>
        ((await commentsOf(who, id).expect(200)).body.items as Listed).map(
          (c) => c.content,
        );

      // On its way there over ActivityPub: not listed or counted there yet.
      const own = await http()
        .post(`/api/v1/posts/${id}/comments`)
        .set(olena.auth)
        .send({ content: 'Ще в дорозі' })
        .expect(201);
      const page = (await commentsOf(olena, id).expect(200)).body
        .items as Listed;
      expect(page.map((c) => c.content)).toEqual([
        expect.stringContaining('Ще в дорозі'),
        expect.stringContaining('Від автора'),
      ]);
      // Hers to edit and delete here.
      expect(page[0]).toMatchObject({
        id: own.body.id,
        permissions: { edit: true, delete: true },
      });
      expect((await postOf(olena, id)).comments).toBe(2);
      expect((await wallOf(olena)).get(post.uri)!.comments).toBe(2);
      // Someone else here who reads the post reads it too, as before.
      expect(await contents(neighbour)).toEqual([
        expect.stringContaining('Ще в дорозі'),
        expect.stringContaining('Від автора'),
      ]);
      expect((await postOf(neighbour, id)).comments).toBe(2);

      // Come there: listed and counted there, once.
      const [{ uri: ownUri }] = await db().query<{ uri: string }[]>(
        'SELECT uri FROM posts WHERE id = $1',
        [own.body.id],
      );
      const ownThere = remoteComment(post.uri, 'Ще в дорозі', {
        uri: ownUri,
        author: {
          uri: actorUri(t, olena),
          handle: `@${olena.account.username}@here`,
          name: null,
          type: 'person',
        },
        createdAt: new Date().toISOString(),
      });
      listed.set(post.uri, () => [ownThere, byAuthor]);
      counted.set(post.uri, () => ({
        likes: 0,
        comments: 2,
        liked: false,
        commentsFromAskingServer: 1,
      }));
      expect(
        ((await commentsOf(olena, id).expect(200)).body.items as Listed).map(
          (c) => c.id,
        )[0],
      ).toBe(own.body.id);
      expect(await contents(olena)).toHaveLength(2);
      expect((await postOf(olena, id)).comments).toBe(2);

      // Deleted here, while its Delete is on its way there: gone here.
      await http()
        .delete(`/api/v1/posts/${own.body.id}`)
        .set(olena.auth)
        .expect(204);
      expect(await contents(olena)).toEqual([
        expect.stringContaining('Від автора'),
      ]);
      expect((await postOf(olena, id)).comments).toBe(1);

      // A server that doesn't say how many are of people here: its count.
      await http()
        .post(`/api/v1/posts/${id}/comments`)
        .set(olena.auth)
        .send({ content: 'Ще одна' })
        .expect(201);
      counted.set(post.uri, () => ({ likes: 0, comments: 1, liked: false }));
      expect((await postOf(olena, id)).comments).toBe(1);
    }, 30_000);

    it('adds comments written here to the first page of theirs only, down to its oldest unless it is the only one', async () => {
      const olena = await registerUser(t);
      const post = wallPost('<p>Довга розмова</p>', 'public');
      a.serveWith('/people-api/people/remote/posts', () => ({
        items: [post],
        nextCursor: null,
      }));
      const id = (await wallOf(olena)).get(post.uri)!.id;
      const write = async (content: string) =>
        (
          await http()
            .post(`/api/v1/posts/${id}/comments`)
            .set(olena.auth)
            .send({ content })
            .expect(201)
        ).body.id as string;
      // Neither come there: one written an hour ago, one now.
      const older = await write('Давній');
      await db().query(
        `UPDATE posts SET created_at = now() - interval '1 hour' WHERE id = $1`,
        [older],
      );
      await write('Свіжий');
      const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
      const first = [
        remoteComment(post.uri, 'Перший там', { createdAt: ago(30_000) }),
        remoteComment(post.uri, 'Другий там', { createdAt: ago(40_000) }),
      ];
      const next = newId();
      const last = [
        remoteComment(post.uri, 'Давнє там', { createdAt: ago(7_200_000) }),
      ];
      listed.set(post.uri, (_signedBy, cursor) =>
        cursor === next
          ? { items: last, nextCursor: null }
          : { items: first, nextCursor: next },
      );
      const contents = async (query: Record<string, string> = {}) => {
        const res = await commentsOf(olena, id).query(query).expect(200);
        return {
          contents: (res.body.items as { content: string }[]).map(
            (c) => c.content,
          ),
          nextCursor: res.body.nextCursor as string | null,
        };
      };

      // The first of several pages: those newer than its oldest.
      expect(await contents()).toEqual({
        contents: [
          expect.stringContaining('Свіжий'),
          expect.stringContaining('Перший там'),
          expect.stringContaining('Другий там'),
        ],
        nextCursor: next,
      });
      // A later page: theirs only, so nothing shows twice.
      expect(await contents({ cursor: next })).toEqual({
        contents: [expect.stringContaining('Давнє там')],
        nextCursor: null,
      });
      // Their only page: all of them, in time order.
      listed.set(post.uri, () => first);
      expect((await contents()).contents).toEqual([
        expect.stringContaining('Свіжий'),
        expect.stringContaining('Перший там'),
        expect.stringContaining('Другий там'),
        expect.stringContaining('Давній'),
      ]);
    }, 30_000);

    it('liking it sends a Like to the author’s inbox, as before', async () => {
      const olena = await registerUser(t);
      const post = wallPost('<p>Вподобайте</p>', 'public');
      a.serveWith('/people-api/people/remote/posts', () => ({
        items: [post],
        nextCursor: null,
      }));
      const id = (await wallOf(olena)).get(post.uri)!.id;
      // Not there yet.
      counted.set(post.uri, () => ({ likes: 4, comments: 0, liked: false }));
      const sent = a.sent.length;

      const res = await http()
        .put(`/api/v1/posts/${id}/like`)
        .set(olena.auth)
        .expect(200);
      // As the post shows it on reload: their count, with this like.
      expect(res.body).toEqual({ count: 5, liked: true });
      const like = await a.waitFor(
        (activity) =>
          activity.type === 'Like' &&
          activity.actor === actorUri(t, olena) &&
          activity.object === post.uri,
      );
      expect(like.id).toMatch(`${actorUri(t, olena)}#likes/`);
      // Their own like is the one made here, while it is on its way there.
      expect((await postOf(olena, id)).likes).toEqual({
        count: 5,
        liked: true,
      });
      // Counted there once it came.
      counted.set(post.uri, () => ({ likes: 5, comments: 0, liked: true }));
      expect((await postOf(olena, id)).likes).toEqual({
        count: 5,
        liked: true,
      });

      // Commenting goes there over ActivityPub too.
      await http()
        .post(`/api/v1/posts/${id}/comments`)
        .set(olena.auth)
        .send({ content: 'Гарно' })
        .expect(201);
      await a.waitFor(
        (activity) =>
          activity.type === 'Create' &&
          (activity.object as { inReplyTo?: string } | undefined)?.inReplyTo ===
            post.uri,
      );
      // Taken back here first; their count, less it, until the Undo comes.
      const back = await http()
        .delete(`/api/v1/posts/${id}/like`)
        .set(olena.auth)
        .expect(200);
      expect(back.body).toEqual({ count: 4, liked: false });
      expect((await postOf(olena, id)).likes).toEqual({
        count: 4,
        liked: false,
      });
      // Nothing of it asked of the API between servers.
      expect(
        a.sent
          .slice(sent)
          .filter((r) => r.path !== '/group-members-api/posts/state'),
      ).toEqual([]);
    }, 30_000);

    it('counts here at once while it isn’t known whether their server answers for its people, and there once it is', async () => {
      const olena = await registerUser(t);
      const slow = await RemoteServer.start();
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      // Its NodeInfo comes late: as a server whose address is black-holed,
      // until it comes.
      slow.serveWith('/.well-known/nodeinfo', async () => {
        await released;
        return {
          links: [
            {
              rel: 'http://nodeinfo.diaspora.software/ns/schema/2.1',
              href: `${slow.origin}/nodeinfo/2.1`,
            },
          ],
        };
      });
      slow.serveWith('/nodeinfo/2.1', () => ({
        version: '2.1',
        software: { name: 'pletyvo', version: '1.0.0' },
        protocols: ['activitypub'],
        services: { inbound: [], outbound: [] },
        openRegistrations: true,
        usage: { users: {}, localPosts: 0 },
        metadata: { pletyvo: { groupMembers: 1, profiles: 1 } },
      }));
      slow.answer('POST', '/group-members-api/posts/state', (_url, body) => ({
        status: 200,
        body: {
          items: (body as { uris: string[] }).uris.map((uri) => ({
            uri,
            likes: 7,
            comments: 2,
            liked: false,
          })),
        },
      }));
      try {
        const slowHost = new URL(slow.origin).host;
        const [actor] = await db().query<{ id: string }[]>(
          `INSERT INTO actors (type, username, domain, uri, inbox_url, display_name)
           VALUES ('person', 'povilna', $1, $2, $3, 'Повільна') RETURNING id`,
          [slowHost, `${slow.origin}/users/povilna`, `${slow.origin}/inbox`],
        );
        const id = newId();
        await db().query(
          `INSERT INTO posts (id, uri, author_actor_id, wall_actor_id, visibility, content_source, content_html)
           VALUES ($1, $2, $3, $3, 'public', 'Повільна', '<p>Повільна</p>')`,
          [id, `${slow.origin}/notes/${id}`, actor.id],
        );
        const commentId = newId();
        await db().query(
          `INSERT INTO posts (id, uri, author_actor_id, wall_actor_id, visibility, reply_to_post_id, content_source, content_html)
           VALUES ($1, $2, $3, $3, 'public', $4, 'Коментар', '<p>Коментар</p>')`,
          [commentId, `${slow.origin}/notes/${commentId}`, actor.id, id],
        );
        await db().query(
          'INSERT INTO post_likes (post_id, actor_id) VALUES ($1, $2)',
          [id, actor.id],
        );

        // Not known yet: counted here, at once, and asked in the background.
        const timed = async <T>(work: () => Promise<T>) => {
          const started = Date.now();
          const result = await work();
          expect(Date.now() - started).toBeLessThan(1_000);
          return result;
        };
        expect(await timed(() => postOf(olena, id))).toMatchObject({
          likes: { count: 1 },
          comments: 1,
        });
        const liked = await timed(() =>
          http().put(`/api/v1/posts/${id}/like`).set(olena.auth).expect(200),
        );
        expect(liked.body).toEqual({ count: 2, liked: true });
        const likedComment = await timed(() =>
          http()
            .put(`/api/v1/posts/${commentId}/like`)
            .set(olena.auth)
            .expect(200),
        );
        expect(likedComment.body).toEqual({ count: 1, liked: true });
        expect(slow.sent).toEqual([]);

        // Known once its NodeInfo comes: counted there, with her like here.
        release();
        await until(async () => (await postOf(olena, id)).likes.count === 8);
        expect(await postOf(olena, id)).toMatchObject({
          likes: { count: 8, liked: true },
          comments: 2,
        });
      } finally {
        release();
        await slow.stop();
      }
    }, 30_000);

    it('asks nothing of a server that doesn’t answer for its people, or is silent about it, or is blocked', async () => {
      const olena = await registerUser(t);
      const old = await RemoteServer.start();
      old.speaksPletyvo({ profiles: false });
      const quiet = await RemoteServer.start();
      // NodeInfo that says nothing yet: whether it answers is unknown.
      quiet.serveWith('/.well-known/nodeinfo', () => 503);
      try {
        for (const server of [old, quiet]) {
          server.answer('POST', '/group-members-api/posts/state', () => ({
            status: 200,
            body: { items: [] },
          }));
          const serverHost = new URL(server.origin).host;
          const [actor] = await db().query<{ id: string }[]>(
            `INSERT INTO actors (type, username, domain, uri, inbox_url, display_name)
             VALUES ('person', 'stara', $1, $2, $3, 'Стара') RETURNING id`,
            [
              serverHost,
              `${server.origin}/users/stara`,
              `${server.origin}/inbox`,
            ],
          );
          const id = newId();
          await db().query(
            `INSERT INTO posts (id, uri, author_actor_id, wall_actor_id, visibility, content_source, content_html)
             VALUES ($1, $2, $3, $3, 'public', 'Стара', '<p>Стара</p>')`,
            [id, `${server.origin}/notes/${id}`, actor.id],
          );
          await db().query(
            'INSERT INTO post_likes (post_id, actor_id) VALUES ($1, $2)',
            [id, actor.id],
          );
          const shown = await postOf(olena, id);
          expect(shown).toMatchObject({ likes: { count: 1 }, comments: 0 });
          await commentsOf(olena, id).expect(200);
          expect(server.sent).toEqual([]);
          expect(
            server.gets.some((g) => g.path.startsWith('/group-members-api')),
          ).toBe(false);
        }
      } finally {
        await old.stop();
        await quiet.stop();
      }

      // Blocked: never asked, whatever it answered before.
      const post = wallPost('<p>Із заблокованого</p>', 'public');
      a.serveWith('/people-api/people/remote/posts', () => ({
        items: [post],
        nextCursor: null,
      }));
      const id = (await wallOf(olena)).get(post.uri)!.id;
      counted.set(post.uri, () => ({ likes: 9, comments: 9, liked: false }));
      expect((await postOf(olena, id)).likes.count).toBe(9);
      const blocks = t.app.get(FederationBlocks);
      const admin = { id: newId(), actorId: newId() } as User;
      await blocks.block(admin, new URL(a.origin).hostname);
      try {
        const sent = a.sent.length;
        const gets = a.gets.length;
        const res = await http()
          .get(`/api/v1/posts/${id}`)
          .set(olena.auth)
          .expect(200);
        expect(res.body).toMatchObject({ likes: { count: 0 }, comments: 0 });
        await commentsOf(olena, id).expect(200);
        expect(a.sent.length).toBe(sent);
        expect(
          a.gets
            .slice(gets)
            .filter(
              (g) =>
                g.path.startsWith('/group-members-api') ||
                g.path.includes('nodeinfo'),
            ),
        ).toEqual([]);
      } finally {
        await blocks.unblock(admin, new URL(a.origin).hostname);
      }
    }, 30_000);
  });

  describe('rate limits', () => {
    let limited: TestApp;

    beforeAll(async () => {
      limited = await createTestApp({ throttle: true });
    });

    afterAll(async () => {
      await limited.app.close();
    });

    it('opens about 30 albums of other servers a minute per person, and leaves albums here alone', async () => {
      const p = person();
      const id = newId();
      const listed = remoteAlbum(id);
      a.serveWith(`/people-api/people/${p.name}/albums`, () => ({
        items: [listed],
        fromPosts: { photoCount: 0 },
      }));
      a.serveWith(`/people-api/albums/${id}`, () => ({
        ...listed,
        photos: [],
      }));
      const olena = await registerUser(limited);
      const kept = (
        await limited
          .http()
          .get(`/api/v1/profiles/${encodeURIComponent(p.handle)}/albums`)
          .set(olena.auth)
          .expect(200)
      ).body.items[0].id as string;
      const open = (albumId: string, who: Person = olena) =>
        limited.http().get(`/api/v1/albums/${albumId}`).set(who.auth);

      for (let n = 0; n < 30; n++) await open(kept).expect(200);
      const before = asked(`/people-api/albums/${id}`);
      const res = await open(kept).expect(429);
      expect(res.body.errorCode).toBe('TOO_MANY_REQUESTS');
      expect(asked(`/people-api/albums/${id}`)).toBe(before);
      // Another person opens it as before.
      await open(kept, await registerUser(limited)).expect(200);
      // An album here asks no other server.
      const own = (
        await limited
          .http()
          .post('/api/v1/albums')
          .set(olena.auth)
          .send({ title: 'Тут' })
          .expect(201)
      ).body.id as string;
      for (let n = 0; n < 31; n++) await open(own).expect(200);
    }, 30_000);
  });

  describe('who may ask', () => {
    it('404 when not signed in', async () => {
      const p = person();
      const before = a.gets.length;
      const res = await profile(p.handle).expect(404);
      expect(res.body.errorCode).toBe('PROFILE_NOT_FOUND');
      await http()
        .get(`/api/v1/walls/${encodeURIComponent(p.handle)}/posts`)
        .expect(404);
      for (const path of ['albums', 'photos']) {
        const res = await http()
          .get(`/api/v1/profiles/${encodeURIComponent(p.handle)}/${path}`)
          .expect(404);
        expect(res.body.errorCode).toBe('PROFILE_NOT_FOUND');
      }
      expect(a.gets.length).toBe(before);
    });

    it('403 for a blocked server, and nothing is asked', async () => {
      const p = person();
      const olena = await registerUser(t);
      // Known here already.
      await profile(p.handle, olena).expect(200);
      const blocks = t.app.get(FederationBlocks);
      const admin = { id: newId(), actorId: newId() } as User;
      await blocks.block(admin, new URL(a.origin).hostname);
      try {
        const before = a.gets.length;
        for (const handle of [p.handle, `@nobody@${host()}`]) {
          const page = await profile(handle, olena).expect(403);
          expect(page.body.errorCode).toBe('FEDERATION_DOMAIN_BLOCKED');
          const posts = await wall(handle, olena).expect(403);
          expect(posts.body.errorCode).toBe('FEDERATION_DOMAIN_BLOCKED');
          for (const res of [
            await albums(handle, olena).expect(403),
            await photos(handle, olena).expect(403),
          ])
            expect(res.body.errorCode).toBe('FEDERATION_DOMAIN_BLOCKED');
        }
        expect(a.gets.length).toBe(before);
      } finally {
        await blocks.unblock(admin, new URL(a.origin).hostname);
      }
    });

    it('opens a person at an address kept here for a group that had it before, and their wall', async () => {
      const oksana = person();
      const olena = await registerUser(t);
      // A group had the name there before, and is kept here with it.
      await db().query(
        `INSERT INTO actors (type, username, domain, uri, inbox_url, display_name)
         VALUES ('group', $1, $2, $3, $4, 'Колишня група')`,
        [
          oksana.name,
          host(),
          `${a.origin}/groups/${oksana.name}`,
          `${a.origin}/groups/${oksana.name}/inbox`,
        ],
      );

      const res = await profile(oksana.handle, olena).expect(200);
      expect(res.body).toMatchObject({ handle: oksana.handle });
      // The name is theirs now: their wall opens too.
      await wall(oksana.handle, olena).expect(200);
      await profile(oksana.handle, olena).expect(200);
    });

    it('finds no person at the address of a group', async () => {
      const id = `${a.origin}/groups/kino`;
      a.webFinger('kino', id);
      a.serve(
        '/groups/kino',
        a.personAt('/groups/kino', {
          type: 'Group',
          preferredUsername: 'kino',
        }),
      );
      const olena = await registerUser(t);
      const res = await profile(`@kino@${host()}`, olena).expect(404);
      expect(res.body.errorCode).toBe('PROFILE_NOT_FOUND');
      expect(
        a.gets.some((g) => g.path.startsWith('/people-api/people/kino')),
      ).toBe(false);
    });
  });
});
