import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import { DataSource } from 'typeorm';
import { newId } from '../src/common/ids.js';
import { FederationBlocks } from '../src/federation-blocks/federation-blocks.service.js';
import type { User } from '../src/users/user.entity.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  actorUri,
  befriendRemote,
  remoteHandle,
  until,
} from './support/remote-friends.js';
import { RemoteServer } from './support/remote-server.js';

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
    await a.stop();
    await t.app.close();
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

  describe('a friend’s posts for friends', () => {
    it('a followers post shown to a friend is not shown to a non-friend here', async () => {
      const friend = await registerUser(t);
      await befriendRemote(t, friend, a);
      const stranger = await registerUser(t);
      const forFriends = wallPost('<p>Лише для друзів</p>', 'followers');
      const forAll = wallPost('<p>Для всіх</p>', 'public');
      a.serveWith('/people-api/people/remote/posts', (_url, signedBy) => ({
        items: signedBy === keyOf(friend) ? [forFriends, forAll] : [forAll],
        nextCursor: null,
      }));

      const theirs = await wall(remoteHandle(a), friend).expect(200);
      const items = theirs.body.items as {
        id: string;
        url: string;
        content: string;
        visibility: string;
      }[];
      expect(items.map((p) => p.content)).toEqual([
        expect.stringContaining('Лише для друзів'),
        expect.stringContaining('Для всіх'),
      ]);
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
        const friendSilent = await wall(remoteHandle(a), friend).expect(200);
        expect(
          (friendSilent.body.items as { url: string }[]).map((p) => p.url),
        ).toContain(forFriends.uri);
      } finally {
        a.unhang('/people-api/people/remote/posts');
      }
    }, 40_000);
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
        expect(old.gets.some((g) => g.path.startsWith('/people-api'))).toBe(
          false,
        );
      } finally {
        await old.stop();
      }
    });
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
        }
        expect(a.gets.length).toBe(before);
      } finally {
        await blocks.unblock(admin, new URL(a.origin).hostname);
      }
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
