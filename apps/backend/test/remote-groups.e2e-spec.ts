import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import sharp from 'sharp';
import type { Repository } from 'typeorm';
import { ActorsService } from '../src/actors/actors.service.js';
import { newId } from '../src/common/ids.js';
import { GroupMember } from '../src/groups/group-member.entity.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { actorUri } from './support/remote-friends.js';
import { RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

/**
 * This server relaying what its people ask of a group on another Pletyvo
 * server (A, played by a RemoteServer answering the API between servers).
 */
describe('Groups of other Pletyvo servers, through this one (e2e)', () => {
  let t: TestApp;
  let a: RemoteServer;
  let slugs = 0;

  beforeAll(async () => {
    t = await createTestApp();
    a = await RemoteServer.start();
    a.speaksPletyvo();
    a.serve(
      '/users/ivan',
      a.personAt('/users/ivan', { preferredUsername: 'ivan', name: 'Іван' }),
    );
  });

  afterAll(async () => {
    await a.stop();
    await t.app.close();
  });

  const http = () => t.http();
  const memberships = () =>
    t.app.get<Repository<GroupMember>>(getRepositoryToken(GroupMember));
  const host = () => new URL(a.origin).host;

  /** What A answers about one group, as a test sets it. */
  interface Group {
    slug: string;
    id: string;
    handle: string;
    membership: {
      role: string;
      status: string;
      joinedAt: string | null;
    } | null;
    posts: object[];
    joinAnswer: { status: number; body?: unknown };
  }

  const card = (g: Group) => ({
    slug: g.slug,
    handle: `@${g.slug}@${host()}`,
    uri: g.id,
    name: 'Кіноклуб на Подолі',
    description: 'Дивимося кіно.',
    rules: null,
    topics: ['кіно'],
    joinPolicy: 'invite',
    postPolicy: 'members',
    accent: 'oak',
    coverPattern: 'weave',
    avatar: null,
    cover: null,
    counts: { members: 7, posts: g.posts.length },
    membership: g.membership,
    permissions: {
      comment: g.membership?.status === 'active',
      seeMembers: true,
    },
  });
  const remotePost = (g: Group, content: string, visibility: string) => ({
    uri: `${a.origin}/posts/${newId()}`,
    author: {
      uri: `${a.origin}/users/ivan`,
      handle: `@ivan@${host()}`,
      name: 'Іван',
      type: 'person',
    },
    contentHtml: content,
    media: [],
    visibility,
    pinned: false,
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    editedAt: null,
  });
  /** A group on A, with a public post and one for members. */
  const group = (): Group => {
    const slug = `kino${++slugs}`;
    const id = `${a.origin}/groups/${slug}`;
    const g: Group = {
      slug,
      id,
      handle: `@${slug}@${host()}`,
      membership: null,
      posts: [],
      joinAnswer: {
        status: 403,
        body: { statusCode: 403, errorCode: 'INVITE_ONLY', message: 'No' },
      },
    };
    g.posts = [
      remotePost(g, '<p>For members</p><script>alert(1)</script>', 'members'),
      remotePost(g, '<p>For everyone</p>', 'public'),
    ];
    a.webFinger(slug, id);
    a.serve(
      id.replace(a.origin, ''),
      a.personAt(`/groups/${slug}`, {
        type: 'Group',
        preferredUsername: slug,
        name: 'Кіноклуб на Подолі',
      }),
    );
    const api = `/group-members-api/groups/${slug}`;
    a.serveWith(api, () => card(g));
    a.serveWith(`${api}/posts`, () => ({
      items:
        g.membership?.status === 'active'
          ? g.posts
          : g.posts.filter(
              (p) => (p as { visibility: string }).visibility === 'public',
            ),
      nextCursor: null,
    }));
    a.serveWith(`${api}/members`, () => ({
      items: [
        {
          actor: {
            uri: `${a.origin}/users/ivan`,
            handle: `@ivan@${host()}`,
            name: 'Іван',
            type: 'person',
          },
          role: 'owner',
          joinedAt: new Date().toISOString(),
        },
      ],
      nextCursor: null,
    }));
    a.answer('POST', `${api}/join`, () => {
      if (g.joinAnswer.status === 200)
        g.membership = g.joinAnswer.body as Group['membership'];
      return g.joinAnswer;
    });
    a.answer('POST', `${api}/leave`, () => {
      g.membership = null;
      return { status: 204 };
    });
    return g;
  };
  const path = (g: Group) => `/api/v1/groups/${encodeURIComponent(g.handle)}`;
  const view = (g: Group, person: Person) =>
    http().get(path(g)).set(person.auth);
  const copyOf = async (g: Group, person: Person) => {
    const actors = t.app.get(ActorsService);
    const groupActor = await actors.findRemote(g.id);
    const local = await actors.findLocal(person.account.username);
    return groupActor && local
      ? memberships().findOneBy({
          groupActorId: groupActor.id,
          memberActorId: local.id,
        })
      : null;
  };
  const feedOf = async (person: Person) =>
    (
      (await http().get('/api/v1/feed').set(person.auth).expect(200)).body as {
        items: { url: string; content: string; wall: { url: string } }[];
      }
    ).items;

  describe('the group', () => {
    it('shows a group of another server as that server answers it, asked in the person’s name', async () => {
      const g = group();
      const olena = await registerUser(t);
      const res = await view(g, olena).expect(200);
      expect(res.body).toMatchObject({
        handle: g.handle,
        url: g.id,
        name: 'Кіноклуб на Подолі',
        description: 'Дивимося кіно.',
        topics: ['кіно'],
        joinPolicy: 'invite',
        membership: null,
        counts: { members: 7 },
        permissions: {
          edit: false,
          post: false,
          moderate: false,
          writeAsGroup: false,
        },
      });
      const asked = a.gets.filter(
        (g2) => g2.path === `/group-members-api/groups/${g.slug}`,
      );
      expect(asked.at(-1)?.signedBy).toBe(`${actorUri(t, olena)}#main-key`);
    });

    it('finds no group on a server that takes no group members', async () => {
      const old = await RemoteServer.start();
      old.speaksPletyvo({ groupMembers: false });
      old.webFinger('kino', `${old.origin}/groups/kino`);
      try {
        const olena = await registerUser(t);
        const res = await http()
          .get(
            `/api/v1/groups/${encodeURIComponent(`@kino@${new URL(old.origin).host}`)}`,
          )
          .set(olena.auth)
          .expect(404);
        expect(res.body.errorCode).toBe('GROUP_NOT_FOUND');
      } finally {
        await old.stop();
      }
    });

    it('shows a group of another server to people signed in here only', async () => {
      const g = group();
      const res = await http().get(path(g)).expect(404);
      expect(res.body.errorCode).toBe('GROUP_NOT_FOUND');
    });

    it('keeps an invitation its server shows, and lists it among the person’s', async () => {
      const g = group();
      const olena = await registerUser(t);
      g.membership = { role: 'member', status: 'invited', joinedAt: null };
      await view(g, olena).expect(200);
      expect((await copyOf(g, olena))?.status).toBe('invited');
      const mine = await http()
        .get('/api/v1/groups/mine')
        .query({ status: 'invited' })
        .set(olena.auth)
        .expect(200);
      expect(mine.body.items).toEqual([
        expect.objectContaining({
          handle: g.handle,
          name: 'Кіноклуб на Подолі',
          joinPolicy: 'invite',
          counts: { members: 7 },
          membership: expect.objectContaining({ status: 'invited' }),
        }),
      ]);
    });

    it('drops its copy when the group’s server says the person is no longer in it', async () => {
      const g = group();
      const olena = await registerUser(t);
      g.membership = {
        role: 'member',
        status: 'active',
        joinedAt: new Date().toISOString(),
      };
      await view(g, olena).expect(200);
      expect((await copyOf(g, olena))?.status).toBe('active');
      g.membership = null;
      await view(g, olena).expect(200);
      expect(await copyOf(g, olena)).toBeNull();
    });

    it('relays the members list', async () => {
      const g = group();
      const olena = await registerUser(t);
      const res = await http()
        .get(`${path(g)}/members`)
        .set(olena.auth)
        .expect(200);
      expect(res.body.items).toEqual([
        expect.objectContaining({
          role: 'owner',
          actor: expect.objectContaining({ handle: `@ivan@${host()}` }),
        }),
      ]);
    });
  });

  describe('joining and leaving', () => {
    it('joins through the group’s server, then keeps and shows its posts for members', async () => {
      const g = group();
      const olena = await registerUser(t);
      g.joinAnswer = {
        status: 200,
        body: {
          role: 'member',
          status: 'active',
          joinedAt: new Date().toISOString(),
        },
      };
      const res = await http()
        .post(`${path(g)}/join`)
        .set(olena.auth)
        .expect(200);
      expect(res.body.status).toBe('active');
      expect(a.sent.at(-1)).toMatchObject({
        method: 'POST',
        path: `/group-members-api/groups/${g.slug}/join`,
        signedBy: `${actorUri(t, olena)}#main-key`,
      });
      expect((await copyOf(g, olena))?.status).toBe('active');
      const feed = await feedOf(olena);
      const forMembers = feed.find((p) => p.content.includes('For members'));
      expect(forMembers?.wall.url).toBe(g.id);
      // Its HTML is read as text, as for any post from another server.
      expect(forMembers?.content).not.toContain('<script>');
    });

    it('says what the group’s server says when it refuses', async () => {
      const g = group();
      const olena = await registerUser(t);
      const res = await http()
        .post(`${path(g)}/join`)
        .set(olena.auth)
        .expect(403);
      expect(res.body.errorCode).toBe('INVITE_ONLY');
      expect(await copyOf(g, olena)).toBeNull();
    });

    it('asks to join, keeping the request', async () => {
      const g = group();
      const olena = await registerUser(t);
      g.joinAnswer = {
        status: 200,
        body: { role: 'member', status: 'pending', joinedAt: null },
      };
      await http()
        .post(`${path(g)}/join`)
        .set(olena.auth)
        .expect(200);
      expect((await copyOf(g, olena))?.status).toBe('pending');
    });

    it('leaves through the group’s server, and forgets its posts for members', async () => {
      const g = group();
      const olena = await registerUser(t);
      g.joinAnswer = {
        status: 200,
        body: {
          role: 'member',
          status: 'active',
          joinedAt: new Date().toISOString(),
        },
      };
      await http()
        .post(`${path(g)}/join`)
        .set(olena.auth)
        .expect(200);
      expect(
        (await feedOf(olena)).some((p) => p.content.includes('For members')),
      ).toBe(true);
      await http()
        .post(`${path(g)}/leave`)
        .query({ expect: 'active' })
        .set(olena.auth)
        .expect(204);
      expect(a.sent.at(-1)?.path).toBe(
        `/group-members-api/groups/${g.slug}/leave?expect=active`,
      );
      expect(await copyOf(g, olena)).toBeNull();
      expect(
        (await feedOf(olena)).some((p) => p.content.includes('For members')),
      ).toBe(false);
    });
  });

  describe('its wall', () => {
    it('shows the posts the group’s server shows the person, kept here', async () => {
      const g = group();
      const olena = await registerUser(t);
      const res = await http()
        .get(`/api/v1/walls/${encodeURIComponent(g.handle)}/posts`)
        .set(olena.auth)
        .expect(200);
      const items = res.body.items as {
        id: string;
        url: string;
        content: string;
      }[];
      expect(items.map((p) => p.content)).toEqual([
        expect.stringContaining('For everyone'),
      ]);
      // Kept here: it opens by this server's id.
      await http()
        .get(`/api/v1/posts/${items[0].id}`)
        .set(olena.auth)
        .expect(200);
    });
  });

  describe('when the group’s server is silent', () => {
    it('shows what is known of the group, and says so; nothing done there goes', async () => {
      const silent = await RemoteServer.start();
      silent.speaksPletyvo();
      const slug = 'tykha';
      const id = `${silent.origin}/groups/${slug}`;
      silent.webFinger(slug, id);
      silent.serve(
        `/groups/${slug}`,
        silent.personAt(`/groups/${slug}`, {
          type: 'Group',
          preferredUsername: slug,
          name: 'Тиха група',
        }),
      );
      silent.serveWith(`/group-members-api/groups/${slug}`, () => ({
        slug,
        handle: `@${slug}@${new URL(silent.origin).host}`,
        uri: id,
        name: 'Тиха група',
        description: null,
        rules: null,
        topics: [],
        joinPolicy: 'open',
        postPolicy: 'members',
        accent: 'sand',
        coverPattern: 'weave',
        avatar: null,
        cover: null,
        counts: { members: 1, posts: 0 },
        // Invited: in touch with it, so its card is kept here.
        membership: { role: 'member', status: 'invited', joinedAt: null },
        permissions: { comment: false, seeMembers: true },
      }));
      const olena = await registerUser(t);
      const handle = encodeURIComponent(
        `@${slug}@${new URL(silent.origin).host}`,
      );
      await http().get(`/api/v1/groups/${handle}`).set(olena.auth).expect(200);
      await silent.stop();

      const res = await http()
        .get(`/api/v1/groups/${handle}`)
        .set(olena.auth)
        .expect(200);
      expect(res.body).toMatchObject({ name: 'Тиха група', unreachable: true });
      const join = await http()
        .post(`/api/v1/groups/${handle}/join`)
        .set(olena.auth)
        .expect(502);
      expect(join.body.errorCode).toBe('REMOTE_SERVER_UNREACHABLE');
    });
  });

  describe('answers it can’t use', () => {
    it('takes an answer that isn’t what the API says as silence', async () => {
      const g = group();
      a.serveWith(`/group-members-api/groups/${g.slug}`, () => ({ name: 42 }));
      const olena = await registerUser(t);
      const res = await view(g, olena).expect(502);
      expect(res.body.errorCode).toBe('REMOTE_SERVER_UNREACHABLE');
    });

    it('finds no group on a server that never answered', async () => {
      const gone = await RemoteServer.start();
      const where = new URL(gone.origin).host;
      await gone.stop();
      const olena = await registerUser(t);
      await http()
        .get(`/api/v1/groups/${encodeURIComponent(`@kino@${where}`)}`)
        .set(olena.auth)
        .expect(404);
    });

    it('shows no requests or bans of a group of another server', async () => {
      const g = group();
      const olena = await registerUser(t);
      await http()
        .get(`${path(g)}/members`)
        .query({ status: 'pending' })
        .set(olena.auth)
        .expect(404);
    });
  });

  describe('likes and comments, on the group’s server', () => {
    /** A member of a group on A, with its posts kept here; A answers likes and comments. */
    const memberWithPosts = async () => {
      const g = group();
      const olena = await registerUser(t);
      g.joinAnswer = {
        status: 200,
        body: {
          role: 'member',
          status: 'active',
          joinedAt: new Date().toISOString(),
        },
      };
      await http()
        .post(`${path(g)}/join`)
        .set(olena.auth)
        .expect(200);
      const feed = await feedOf(olena);
      const kept = feed.filter((p) => p.wall.url === g.id) as unknown as {
        id: string;
        url: string;
      }[];
      return { g, olena, kept };
    };
    const comment = (
      postUri: string,
      content: string,
      mine: string | false,
    ) => ({
      uri: `${a.origin}/posts/${newId()}`,
      postUri,
      author: mine
        ? { uri: mine, handle: '@olena@here', name: null, type: 'person' }
        : {
            uri: `${a.origin}/users/ivan`,
            handle: `@ivan@${host()}`,
            name: 'Іван',
            type: 'person',
          },
      contentHtml: `<p>${content}</p>`,
      media: [],
      likes: 1,
      liked: false,
      createdAt: new Date().toISOString(),
      editedAt: null,
      mine: mine !== false,
    });
    let liked = new Set<string>();
    const comments = new Map<string, ReturnType<typeof comment>[]>();
    beforeAll(() => {
      a.answer('POST', '/group-members-api/posts/state', (_url, body) => ({
        status: 200,
        body: {
          items: (body as { uris: string[] }).uris.map((uri) => ({
            uri,
            likes: 5 + (liked.has(uri) ? 1 : 0),
            comments: (comments.get(uri) ?? []).length,
            liked: liked.has(uri),
          })),
        },
      }));
      a.answer('PUT', '/group-members-api/posts/like', (url) => {
        liked.add(url.searchParams.get('uri')!);
        return { status: 200, body: { likes: 6, liked: true } };
      });
      a.answer('DELETE', '/group-members-api/posts/like', (url) => {
        liked.delete(url.searchParams.get('uri')!);
        return { status: 200, body: { likes: 5, liked: false } };
      });
      a.serveWith('/group-members-api/posts/comments', (url) => ({
        items: comments.get(url.searchParams.get('uri')!) ?? [],
        nextCursor: null,
      }));
      a.answer(
        'POST',
        '/group-members-api/posts/comments',
        (_url, body, signedBy) => {
          const { uri, content } = body as { uri: string; content: string };
          const made = comment(
            uri,
            content,
            signedBy!.replace('#main-key', ''),
          );
          comments.set(uri, [...(comments.get(uri) ?? []), made]);
          return { status: 201, body: made };
        },
      );
      a.answer('DELETE', '/group-members-api/comments', (url) => {
        const uri = url.searchParams.get('uri')!;
        for (const [post, list] of comments)
          comments.set(
            post,
            list.filter((c) => c.uri !== uri),
          );
        return { status: 204 };
      });
    });
    beforeEach(() => {
      liked = new Set();
      comments.clear();
    });
    const viewOf = async (person: Person, id: string) =>
      (await http().get(`/api/v1/posts/${id}`).set(person.auth).expect(200))
        .body as { likes: { count: number; liked: boolean }; comments: number };

    it('shows the likes and comments its server counts, asking once per page', async () => {
      const { olena, kept } = await memberWithPosts();
      expect(kept).toHaveLength(2);
      const before = a.sent.filter(
        (r) => r.path === '/group-members-api/posts/state',
      ).length;
      const feed = (
        await http().get('/api/v1/feed').set(olena.auth).expect(200)
      ).body.items as {
        url: string;
        likes: { count: number };
        comments: number;
      }[];
      const asked = a.sent.filter(
        (r) => r.path === '/group-members-api/posts/state',
      );
      expect(asked.length - before).toBe(1);
      expect(asked.at(-1)?.signedBy).toBe(`${actorUri(t, olena)}#main-key`);
      for (const post of feed.filter((p) => kept.some((k) => k.url === p.url)))
        expect(post.likes.count).toBe(5);
    });

    it('likes and unlikes on its server, keeping no like here', async () => {
      const { olena, kept } = await memberWithPosts();
      const [post] = kept;
      const res = await http()
        .put(`/api/v1/posts/${post.id}/like`)
        .set(olena.auth)
        .expect(200);
      expect(res.body).toEqual({ count: 6, liked: true });
      expect(a.sent.at(-1)).toMatchObject({
        method: 'PUT',
        path: `/group-members-api/posts/like?uri=${encodeURIComponent(post.url)}`,
      });
      expect((await viewOf(olena, post.id)).likes).toEqual({
        count: 6,
        liked: true,
      });
      const rows = await memberships().manager.query(
        `SELECT 1 FROM post_likes WHERE post_id = $1`,
        [post.id],
      );
      expect(rows).toEqual([]);
      const back = await http()
        .delete(`/api/v1/posts/${post.id}/like`)
        .set(olena.auth)
        .expect(200);
      expect(back.body).toEqual({ count: 5, liked: false });
    });

    it('comments on its server, reads everyone’s comments from there, and deletes its own', async () => {
      const { olena, kept } = await memberWithPosts();
      const [post] = kept;
      comments.set(post.url, [comment(post.url, 'Від Івана', false)]);
      const made = await http()
        .post(`/api/v1/posts/${post.id}/comments`)
        .set(olena.auth)
        .send({ content: 'Привіт' })
        .expect(201);
      expect(made.body.content).toContain('Привіт');
      expect(a.sent.at(-1)).toMatchObject({
        method: 'POST',
        path: '/group-members-api/posts/comments',
        body: { uri: post.url, content: 'Привіт' },
      });
      const list = await http()
        .get(`/api/v1/posts/${post.id}/comments`)
        .set(olena.auth)
        .expect(200);
      const items = list.body.items as {
        id: string;
        content: string;
        author: { handle: string };
      }[];
      expect(items.map((c) => c.content)).toEqual([
        expect.stringContaining('Від Івана'),
        expect.stringContaining('Привіт'),
      ]);
      expect(items[0].author.handle).toBe(`@ivan@${host()}`);
      expect((await viewOf(olena, post.id)).comments).toBe(2);

      await http()
        .delete(`/api/v1/posts/${made.body.id}`)
        .set(olena.auth)
        .expect(204);
      expect(a.sent.at(-1)?.method).toBe('DELETE');
      const after = await http()
        .get(`/api/v1/posts/${post.id}/comments`)
        .set(olena.auth)
        .expect(200);
      expect(after.body.items).toHaveLength(1);
    });

    it('shows what it keeps when the group’s server doesn’t answer about likes', async () => {
      const { olena, kept } = await memberWithPosts();
      a.answer('POST', '/group-members-api/posts/state', () => ({
        status: 500,
      }));
      try {
        const view = await viewOf(olena, kept[0].id);
        expect(view.likes).toEqual({ count: 0, liked: false });
      } finally {
        a.answer('POST', '/group-members-api/posts/state', (_url, body) => ({
          status: 200,
          body: {
            items: (body as { uris: string[] }).uris.map((uri) => ({
              uri,
              likes: 5 + (liked.has(uri) ? 1 : 0),
              comments: (comments.get(uri) ?? []).length,
              liked: liked.has(uri),
            })),
          },
        }));
      }
    });

    it('finds the group’s posts in post search for its members here alone', async () => {
      const { olena } = await memberWithPosts();
      const stranger = await registerUser(t);
      const search = async (person: Person) =>
        (
          (
            await http()
              .get('/api/v1/search/posts')
              .query({ q: 'For members' })
              .set(person.auth)
              .expect(200)
          ).body as { items: unknown[] }
        ).items.length;
      expect(await search(olena)).toBeGreaterThan(0);
      expect(await search(stranger)).toBe(0);
      const everyone = async (person: Person) =>
        (
          (
            await http()
              .get('/api/v1/search/posts')
              .query({ q: 'For everyone' })
              .set(person.auth)
              .expect(200)
          ).body as { items: unknown[] }
        ).items.length;
      expect(await everyone(stranger)).toBe(0);
    });
  });

  describe('pictures', () => {
    const picture = () =>
      sharp({
        create: { width: 40, height: 30, channels: 3, background: '#a33' },
      })
        .png()
        .toBuffer();
    const base = () => t.app.get(ConfigService).get<string>('INSTANCE_URL')!;
    const image = (path: string) => ({
      url: `${a.origin}${path}`,
      smallUrl: `${a.origin}${path}`,
      width: 40,
      height: 30,
      alt: null,
    });
    const asked = (path: string) =>
      a.gets.filter((r) => r.path === path).length;

    it('copies the group’s pictures once and serves them from here', async () => {
      const g = group();
      a.serveBytes(`/media/${g.slug}-avatar.png`, await picture());
      a.serveBytes(`/media/${g.slug}-cover.png`, await picture());
      a.serveWith(`/group-members-api/groups/${g.slug}`, () => ({
        ...card(g),
        avatar: image(`/media/${g.slug}-avatar.png`),
        cover: image(`/media/${g.slug}-cover.png`),
      }));
      const olena = await registerUser(t);
      g.membership = { role: 'member', status: 'invited', joinedAt: null };
      const first = await view(g, olena).expect(200);
      const second = await view(g, olena).expect(200);
      for (const res of [first, second]) {
        expect(res.body.appearance.avatar.url.startsWith(base())).toBe(true);
        expect(res.body.appearance.cover.url.startsWith(base())).toBe(true);
      }
      expect(asked(`/media/${g.slug}-avatar.png`)).toBe(1);
      // In the person's list of groups too.
      const mine = await http()
        .get('/api/v1/groups/mine')
        .query({ status: 'invited' })
        .set(olena.auth)
        .expect(200);
      expect(mine.body.items[0].avatar.url.startsWith(base())).toBe(true);
      // And the copy is a picture this server serves.
      const file = new URL(first.body.appearance.avatar.url).pathname;
      await http().get(file).expect(200);
    });

    it('shows no picture for one that can’t be read, and shows the group all the same', async () => {
      const g = group();
      a.serveBytes(`/media/${g.slug}-broken.png`, Buffer.from('not a picture'));
      a.serveWith(`/group-members-api/groups/${g.slug}`, () => ({
        ...card(g),
        avatar: image(`/media/${g.slug}-broken.png`),
      }));
      const olena = await registerUser(t);
      g.membership = { role: 'member', status: 'invited', joinedAt: null };
      const res = await view(g, olena).expect(200);
      expect(res.body.appearance.avatar).toBeNull();
    });

    it('copies the pictures of the group’s posts it keeps', async () => {
      const g = group();
      a.serveBytes(`/media/${g.slug}-photo.png`, await picture());
      g.posts = [
        {
          ...(remotePost(g, '<p>With a photo</p>', 'public') as object),
          media: [image(`/media/${g.slug}-photo.png`)],
        },
      ];
      const olena = await registerUser(t);
      const res = await http()
        .get(`/api/v1/walls/${encodeURIComponent(g.handle)}/posts`)
        .set(olena.auth)
        .expect(200);
      const [post] = res.body.items as { media: { url: string }[] }[];
      expect(post.media).toHaveLength(1);
      expect(post.media[0].url.startsWith(base())).toBe(true);
      await http()
        .get(`/api/v1/walls/${encodeURIComponent(g.handle)}/posts`)
        .set(olena.auth)
        .expect(200);
      expect(asked(`/media/${g.slug}-photo.png`)).toBe(1);
    });
  });
});
