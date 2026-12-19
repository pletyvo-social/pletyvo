import { getRepositoryToken } from '@nestjs/typeorm';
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
});
