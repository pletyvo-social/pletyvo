import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import sharp from 'sharp';
import { DataSource, type Repository } from 'typeorm';
import { ActorsService } from '../src/actors/actors.service.js';
import { ActivityLog } from '../src/common/activity-log.js';
import { Post } from '../src/posts/post.entity.js';
import { newId } from '../src/common/ids.js';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { FederationBlocks } from '../src/federation-blocks/federation-blocks.service.js';
import type { User } from '../src/users/user.entity.js';
import { GroupMember } from '../src/groups/group-member.entity.js';
import { GROUP_EVENTS } from '../src/groups/group.events.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  actorUri,
  deliver,
  remoteHandle,
  until,
} from './support/remote-friends.js';
import { Actor } from '../src/actors/actor.entity.js';
import { InboxHandlers } from '../src/federation/inbox.handlers.js';
import { RemotePosts } from '../src/federation/remote-posts.js';
import { RemoteGroupsService } from '../src/groups/remote-groups.service.js';
import { RemoteServer, Reply } from './support/remote-server.js';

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
  const actorOf = (person: Person) =>
    t.app
      .get(DataSource)
      .getRepository(Actor)
      .findOneByOrFail({ uri: actorUri(t, person) });

  /** What A answers about one group, as a test sets it. */
  interface Group {
    slug: string;
    id: string;
    handle: string;
    membership: {
      role: string;
      status: string;
      joinedAt: string | null;
      id?: string;
      revision?: number;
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
  /** Signs `person` in again: after the clock moved past their access token. */
  const signInAgain = async (person: Person) => {
    const res = await http()
      .post('/api/v1/auth/login')
      .set('Origin', t.origin)
      .send({ email: person.account.email, password: person.account.password })
      .expect(200);
    return { Authorization: `Bearer ${res.body.accessToken as string}` };
  };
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

    it('opens a group at an address kept here for a person who had it before, and its wall', async () => {
      const g = group();
      const olena = await registerUser(t);
      // A person had the name there before, and is kept here with it.
      await t.app.get(DataSource).query(
        `INSERT INTO actors (type, username, domain, uri, inbox_url, display_name)
         VALUES ('person', $1, $2, $3, $4, 'Колишній')`,
        [
          g.slug,
          host(),
          `${a.origin}/users/${g.slug}`,
          `${a.origin}/users/${g.slug}/inbox`,
        ],
      );

      const res = await view(g, olena).expect(200);
      expect(res.body).toMatchObject({ handle: g.handle, url: g.id });
      // The name is the group's now: its wall opens too.
      const wall = await http()
        .get(`/api/v1/walls/${encodeURIComponent(g.handle)}/posts`)
        .set(olena.auth)
        .expect(200);
      expect(
        (wall.body.items as { content: string }[]).map((p) => p.content),
      ).toEqual([expect.stringContaining('For everyone')]);
      await view(g, olena).expect(200);
    });

    it('shows, joins and lists nothing of a group known here once its server is blocked', async () => {
      const g = group();
      const olena = await registerUser(t);
      await view(g, olena).expect(200);
      const blocks = t.app.get(FederationBlocks);
      const admin = { id: newId(), actorId: newId() } as User;
      await blocks.block(admin, new URL(a.origin).hostname);
      try {
        for (const res of [
          await view(g, olena),
          await http()
            .post(`${path(g)}/join`)
            .set(olena.auth),
          await http()
            .get(`${path(g)}/members`)
            .set(olena.auth),
        ]) {
          expect(res.status).toBe(403);
          expect(res.body.errorCode).toBe('FEDERATION_DOMAIN_BLOCKED');
        }
      } finally {
        await blocks.unblock(admin, new URL(a.origin).hostname);
      }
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

    it('keeps the role its server says apart from the one rules here go by', async () => {
      const g = group();
      const olena = await registerUser(t);
      g.membership = {
        role: 'moderator',
        status: 'active',
        joinedAt: new Date().toISOString(),
      };
      await view(g, olena).expect(200);
      expect(await copyOf(g, olena)).toMatchObject({
        role: 'member',
        originRole: 'moderator',
      });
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

    describe('answers that come late', () => {
      const active = (id: string, revision = 0) => ({
        id,
        revision,
        role: 'member',
        status: 'active',
        joinedAt: new Date().toISOString(),
      });
      /** Opens the group; `meanwhile` runs once its server has answered, before the answer is read. */
      const viewWhile = async (
        g: Group,
        person: Person,
        meanwhile: () => Promise<unknown>,
      ) => {
        const api = `/group-members-api/groups/${g.slug}`;
        a.serveWith(api, async () => {
          const answer = card(g);
          a.serveWith(api, () => card(g));
          await meanwhile();
          return answer;
        });
        await view(g, person).expect(200);
      };

      it('keeps the membership’s id and revision, and shows neither to the app', async () => {
        const g = group();
        const olena = await registerUser(t);
        const id = newId();
        g.membership = active(id, 3);
        const res = await view(g, olena).expect(200);
        expect(Object.keys(res.body.membership as object).sort()).toEqual([
          'joinedAt',
          'role',
          'status',
        ]);
        expect(await copyOf(g, olena)).toMatchObject({
          originId: id,
          revision: 3,
        });
        g.membership = {
          ...active(id, 2),
          status: 'pending',
          joinedAt: null,
        };
        await view(g, olena).expect(200);
        expect(await copyOf(g, olena)).toMatchObject({
          status: 'active',
          revision: 3,
        });
      });

      it('brings back no membership its server ended since', async () => {
        const g = group();
        const olena = await registerUser(t);
        const id = newId();
        g.membership = active(id);
        await view(g, olena).expect(200);
        await viewWhile(g, olena, async () => {
          await deliver(
            t,
            a,
            `/users/${olena.account.username}/inbox`,
            {
              '@context': 'https://www.w3.org/ns/activitystreams',
              id: `${g.id}#removes/${newId()}`,
              type: 'Remove',
              actor: g.id,
              object: actorUri(t, olena),
              target: g.id,
              instrument: `${g.id}#memberships/${id}`,
            },
            `${g.id}#main-key`,
          );
          await until(async () => (await copyOf(g, olena)) === null);
        });
        expect(await copyOf(g, olena)).toBeNull();
      });

      it('ends no membership begun after it was asked', async () => {
        const g = group();
        const olena = await registerUser(t);
        const id = newId();
        await viewWhile(g, olena, async () => {
          g.joinAnswer = { status: 200, body: active(id) };
          const res = await http()
            .post(`${path(g)}/join`)
            .set(olena.auth)
            .expect(200);
          expect(res.body).not.toHaveProperty('id');
        });
        expect(await copyOf(g, olena)).toMatchObject({
          originId: id,
          status: 'active',
        });
      });

      it('leaves for good: an answer from before says nothing', async () => {
        const g = group();
        const olena = await registerUser(t);
        g.membership = active(newId());
        await view(g, olena).expect(200);
        await viewWhile(g, olena, () =>
          http()
            .post(`${path(g)}/leave`)
            .set(olena.auth)
            .expect(204),
        );
        expect(await copyOf(g, olena)).toBeNull();
      });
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

    it('forgets the invitation and its notification once turned down through the group’s server', async () => {
      const g = group();
      const olena = await registerUser(t);
      g.membership = { role: 'member', status: 'invited', joinedAt: null };
      await view(g, olena).expect(200);
      // As its server would have told this one.
      const copy = (await copyOf(g, olena))!;
      const groupActor = await t.app.get(ActorsService).findRemote(g.id);
      t.app.get(EventEmitter2).emit(GROUP_EVENTS.invited, {
        groupId: groupActor!.id,
        membershipId: copy.id,
        actorId: groupActor!.id,
        memberActorId: copy.memberActorId,
      });
      const invites = async () =>
        (
          (
            await http()
              .get('/api/v1/notifications')
              .set(olena.auth)
              .expect(200)
          ).body as {
            items: { type: string }[];
          }
        ).items.filter((n) => n.type === 'group_invite').length;
      await until(async () => (await invites()) === 1);
      await http()
        .post(`${path(g)}/leave`)
        .query({ expect: 'invited' })
        .set(olena.auth)
        .expect(204);
      expect(await copyOf(g, olena)).toBeNull();
      await until(async () => (await invites()) === 0);
    });

    it('turns down an invitation of a server that no longer takes group members, here at least', async () => {
      const old = await RemoteServer.start();
      try {
        old.speaksPletyvo();
        const slug = 'stara';
        const id = `${old.origin}/groups/${slug}`;
        const where = new URL(old.origin).host;
        old.webFinger(slug, id);
        old.serve(
          `/groups/${slug}`,
          old.personAt(`/groups/${slug}`, {
            type: 'Group',
            preferredUsername: slug,
            name: 'Стара',
          }),
        );
        old.serveWith(`/group-members-api/groups/${slug}`, () => ({
          ...card({
            slug,
            id,
            handle: `@${slug}@${where}`,
            membership: null,
            posts: [],
            joinAnswer: { status: 200 },
          }),
          handle: `@${slug}@${where}`,
          uri: id,
          membership: { role: 'member', status: 'invited', joinedAt: null },
        }));
        const olena = await registerUser(t);
        const handle = encodeURIComponent(`@${slug}@${where}`);
        await http()
          .get(`/api/v1/groups/${handle}`)
          .set(olena.auth)
          .expect(200);
        old.speaksPletyvo({ groupMembers: false });
        t.clock.advance(61 * 60_000);
        const auth = await signInAgain(olena);
        await http()
          .post(`/api/v1/groups/${handle}/leave`)
          .query({ expect: 'invited' })
          .set(auth)
          .expect(204);
        const mine = await http()
          .get('/api/v1/groups/mine')
          .query({ status: 'invited' })
          .set(auth)
          .expect(200);
        expect(mine.body.items).toEqual([]);
      } finally {
        await old.stop();
      }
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

    it('shows the posts for members again once the person comes back', async () => {
      const g = group();
      const olena = await registerUser(t);
      const active = {
        status: 200,
        body: {
          role: 'member',
          status: 'active',
          joinedAt: new Date().toISOString(),
        },
      };
      g.joinAnswer = active;
      await http()
        .post(`${path(g)}/join`)
        .set(olena.auth)
        .expect(200);
      await http()
        .post(`${path(g)}/leave`)
        .query({ expect: 'active' })
        .set(olena.auth)
        .expect(204);
      expect(
        (await feedOf(olena)).some((p) => p.content.includes('For members')),
      ).toBe(false);
      g.joinAnswer = active;
      await http()
        .post(`${path(g)}/join`)
        .set(olena.auth)
        .expect(200);
      expect(
        (await feedOf(olena)).some((p) => p.content.includes('For members')),
      ).toBe(true);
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
      // Still so once this server no longer remembers it takes group members.
      t.clock.advance(61 * 60_000);
      const auth = await signInAgain(olena);
      const later = await http()
        .get(`/api/v1/groups/${handle}`)
        .set(auth)
        .expect(200);
      expect(later.body).toMatchObject({
        name: 'Тиха група',
        unreachable: true,
      });
      const joinLater = await http()
        .post(`/api/v1/groups/${handle}/join`)
        .set(auth)
        .expect(502);
      expect(joinLater.body.errorCode).toBe('REMOTE_SERVER_UNREACHABLE');
    });
  });

  describe('answers it can’t use', () => {
    it('takes an answer that isn’t what the API says as silence', async () => {
      const g = group();
      a.serveWith(`/group-members-api/groups/${g.slug}`, () => ({ name: 42 }));
      const olena = await registerUser(t);
      const res = await view(g, olena).set('Accept-Language', 'en').expect(502);
      expect(res.body.errorCode).toBe('REMOTE_SERVER_UNREACHABLE');
      // Saying which server, in the person's language.
      expect(res.body.message).toBe(`Can't reach ${host()} right now.`);
      const inUkrainian = await view(g, olena)
        .set('Accept-Language', 'uk')
        .expect(502);
      expect(inUkrainian.body.message).toBe(`${host()} зараз недоступний.`);
    });

    it('takes an error of the group’s server without a body as its silence', async () => {
      const g = group();
      const olena = await registerUser(t);
      g.joinAnswer = { status: 500, body: null };
      const res = await http()
        .post(`${path(g)}/join`)
        .set(olena.auth)
        .expect(502);
      expect(res.body.errorCode).toBe('REMOTE_SERVER_UNREACHABLE');
    });

    it('says a server that never answered is silent', async () => {
      const gone = await RemoteServer.start();
      const where = new URL(gone.origin).host;
      await gone.stop();
      const olena = await registerUser(t);
      await http()
        .get(`/api/v1/groups/${encodeURIComponent(`@kino@${where}`)}`)
        .set(olena.auth)
        .expect(502);
    });

    it('shows no requests or bans of a group whose server gives people here no roles', async () => {
      const g = group();
      const olena = await registerUser(t);
      await http()
        .get(`${path(g)}/members`)
        .query({ status: 'pending' })
        .set(olena.auth)
        .expect(403);
    });
  });

  const picture = () =>
    sharp({
      create: { width: 40, height: 30, channels: 3, background: '#a33' },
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
      media: [] as ReturnType<typeof image>[],
      likes: 1,
      liked: false,
      createdAt: new Date().toISOString(),
      editedAt: null as string | null,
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

    it('copies a sticker-only comment and removes its local image on a newer revision', async () => {
      const {
        olena,
        kept: [post],
      } = await memberWithPosts();
      const path = '/media/' + newId() + '.png';
      a.serveBytes(path, await picture());
      const item = comment(post.url, '', false);
      item.media = [image(path)];
      comments.set(post.url, [item]);
      const read = async () =>
        (
          await http()
            .get('/api/v1/posts/' + post.id + '/comments')
            .set(olena.auth)
            .expect(200)
        ).body.items[0].media;
      expect(await read()).toHaveLength(1);
      item.media = [];
      item.editedAt = new Date().toISOString();
      expect(await read()).toEqual([]);
      item.editedAt = null;
      item.media = [image(path)];
      expect(await read()).toEqual([]);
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

    it('shows the reactions its server counts, and who gave them', async () => {
      const {
        olena,
        kept: [post],
      } = await memberWithPosts();
      const item = {
        ...comment(post.url, 'Реагуйте', false),
        reactions: [
          { emoji: '🔥', count: 2, mine: false, fromAskingServer: 0 },
          { emoji: 'not one', count: 1, mine: false, fromAskingServer: 0 },
        ],
      };
      comments.set(post.url, [item]);
      const [shown] = (
        await http()
          .get(`/api/v1/posts/${post.id}/comments`)
          .set(olena.auth)
          .expect(200)
      ).body.items as { id: string; reactions: object }[];
      expect(shown.reactions).toEqual({
        items: [{ emoji: '🔥', count: 2, mine: false }],
      });
      const who = async () =>
        (
          await http()
            .get(`/api/v1/posts/${shown.id}/reactions`)
            .set(olena.auth)
            .expect(200)
        ).body as { items: { actor: { handle: string }; emoji: string }[] };
      // An older server doesn't say who.
      expect((await who()).items).toEqual([]);
      a.serveWith('/group-members-api/comments/reactions', (url) =>
        url.searchParams.get('uri') === item.uri
          ? {
              reactions: item.reactions,
              // Olena gave none: she can't, in a group there.
              items: [
                item.author,
                { ...item.author, uri: actorUri(t, olena) },
              ].map((actor) => ({ actor, emoji: '🔥' })),
              nextCursor: newId(),
            }
          : 404,
      );
      const first = (await who()) as unknown as {
        items: object[];
        nextCursor: string;
      };
      expect(first.items).toHaveLength(1);
      expect(first.items).toMatchObject([
        { actor: { handle: `@ivan@${host()}` }, emoji: '🔥' },
      ]);
      // The next page doesn't come: an error, never the end of the list.
      a.serveWith('/group-members-api/comments/reactions', () => 503);
      await http()
        .get(`/api/v1/posts/${shown.id}/reactions`)
        .query({ cursor: first.nextCursor })
        .set(olena.auth)
        .expect(502);
    });

    it('tells who wrote a comment there of the likes and reactions to it, taken back too', async () => {
      const {
        olena,
        kept: [post],
      } = await memberWithPosts();
      const taras = await registerUser(t);
      const made = (
        await http()
          .post(`/api/v1/posts/${post.id}/comments`)
          .set(olena.auth)
          .send({ content: 'Вподобайте' })
          .expect(201)
      ).body as { id: string };
      const uri = comments.get(post.url)![0].uri;
      const told = async (person = olena) =>
        (
          (
            await http()
              .get('/api/v1/notifications')
              .set(person.auth)
              .expect(200)
          ).body.items as {
            type: string;
            comment: { id: string } | null;
            actors: { handle: string }[];
          }[]
        )
          .filter((n) => n.comment?.id === made.id)
          .map((n) => [n.type, n.actors.map((actor) => actor.handle)]);
      const activity = (type: string, n: number, object: unknown = uri) => ({
        '@context': [
          'https://www.w3.org/ns/activitystreams',
          { EmojiReact: 'http://litepub.social/ns#EmojiReact' },
        ],
        id: `${a.origin}/likes/${made.id}/${n}`,
        type,
        actor: a.actorId,
        object,
      });
      const like = activity('Like', 1);
      const react = { ...activity('EmojiReact', 2), content: '🔥' };
      const by = remoteHandle(a);
      await deliver(t, a, '/inbox', like);
      await deliver(t, a, '/inbox', react);
      await until(async () => (await told()).length === 2);
      expect((await told()).toSorted((x, y) => (x[0] < y[0] ? -1 : 1))).toEqual(
        [
          ['like', [by]],
          ['reaction', [by]],
        ],
      );
      // Counted by its server alone.
      const [shown] = (
        await http()
          .get(`/api/v1/posts/${post.id}/comments`)
          .set(olena.auth)
          .expect(200)
      ).body.items as { likes: { count: number } }[];
      expect(shown.likes.count).toBe(1);

      // Nobody of yet another server is taken at their word.
      const other = await RemoteServer.start();
      try {
        const handled = vi.spyOn(t.app.get(InboxHandlers), 'like');
        await deliver(t, other, '/inbox', {
          ...like,
          id: `${other.origin}/likes/1`,
          actor: other.actorId,
        });
        await until(async () => handled.mock.results.length > 0);
        await handled.mock.results[0].value;
        handled.mockRestore();
        expect(await told()).toHaveLength(2);
      } finally {
        await other.stop();
      }
      await deliver(t, a, '/inbox', activity('Undo', 3, like));
      await deliver(t, a, '/inbox', activity('Undo', 4, react));
      await until(async () => (await told()).length === 0);

      // Someone here in the same group.
      await memberships().insert({
        groupActorId: (
          await memberships().findOneByOrFail({
            memberActorId: (await actorOf(olena)).id,
          })
        ).groupActorId,
        memberActorId: (await actorOf(taras)).id,
        role: 'member',
        status: 'active',
        joinedAt: new Date(),
      });
      const mine = (method: 'put' | 'delete') =>
        http()
          [method](`/api/v1/posts/${made.id}/like`)
          .set(taras.auth)
          .expect(200);
      await mine('put');
      await until(async () => (await told()).length === 1);
      await mine('delete');
      await until(async () => (await told()).length === 0);

      const path = '/group-members-api/posts/like';
      const before = a.answers.get(`DELETE ${path}`)!;
      try {
        // Taken back there, though it is no longer for him (he left
        // meanwhile), or though its answer is lost.
        for (const [status, errorCode, here] of [
          [404, 'POST_NOT_FOUND', 404],
          [503, 'UNAVAILABLE', 502],
        ] as const) {
          await mine('put');
          await until(async () => (await told()).length === 1);
          a.answer('DELETE', path, () => ({
            status,
            body: { statusCode: status, errorCode, message: 'No' },
          }));
          await http()
            .delete(`/api/v1/posts/${made.id}/like`)
            .set(taras.auth)
            .expect(here);
          await until(async () => (await told()).length === 0);
        }
      } finally {
        a.answers.set(`DELETE ${path}`, before);
      }
    }, 20_000);

    it.each(['its author', 'the group, there'])(
      'takes back what was told of a comment there once %s deletes it',
      async (by) => {
        const {
          g,
          olena,
          kept: [post],
        } = await memberWithPosts();
        const made = (
          await http()
            .post(`/api/v1/posts/${post.id}/comments`)
            .set(olena.auth)
            .send({ content: 'Ненадовго' })
            .expect(201)
        ).body as { id: string };
        const uri = comments.get(post.url)![0].uri;
        const unread = async () =>
          (
            await http()
              .get('/api/v1/notifications/unread-count')
              .set(olena.auth)
              .expect(200)
          ).body.count as number;
        await deliver(t, a, '/inbox', {
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: `${a.origin}/likes/${made.id}`,
          type: 'Like',
          actor: a.actorId,
          object: uri,
        });
        await until(async () => (await unread()) === 1);
        if (by === 'its author')
          await http()
            .delete(`/api/v1/posts/${made.id}`)
            .set(olena.auth)
            .expect(204);
        else {
          const remove = (actor: string) =>
            deliver(
              t,
              a,
              '/inbox',
              {
                '@context': 'https://www.w3.org/ns/activitystreams',
                id: `${actor}#removes/${made.id}`,
                type: 'Remove',
                actor,
                object: uri,
                target: post.url,
              },
              `${actor}#main-key`,
            );
          // Who wrote the post doesn't say what is under it: the group does.
          const [{ uri: author }] = await memberships().manager.query<
            { uri: string }[]
          >(
            `SELECT a.uri FROM posts p JOIN actors a ON a.id = p.author_actor_id
              WHERE p.id = $1`,
            [post.id],
          );
          const handled = vi.spyOn(t.app.get(RemotePosts), 'commentRemoved');
          await remove(author);
          await until(async () => handled.mock.results.length > 0);
          expect(await handled.mock.results[0].value).toBe(false);
          handled.mockRestore();
          expect(await unread()).toBe(1);
          await remove(g.id);
        }
        await until(async () => (await unread()) === 0);
      },
    );

    it('keeps no comment its server says someone here wrote, unless relayed for them', async () => {
      const { olena, kept } = await memberWithPosts();
      const bohdan = await registerUser(t);
      const [post] = kept;
      comments.set(post.url, [
        comment(post.url, 'Forged for Bohdan', actorUri(t, bohdan)),
        comment(post.url, 'Forged for Olena', actorUri(t, olena)),
        comment(post.url, 'Від Івана', false),
      ]);
      const list = await http()
        .get(`/api/v1/posts/${post.id}/comments`)
        .set(olena.auth)
        .expect(200);
      expect(
        (list.body.items as { content: string }[]).map((c) => c.content),
      ).toEqual([expect.stringContaining('Від Івана')]);
      expect(
        await memberships().manager.query(
          `SELECT 1 FROM posts WHERE content_source LIKE 'Forged%'`,
        ),
      ).toEqual([]);
    });

    it('keeps no new comment of someone known here whose server is blocked', async () => {
      const { olena, kept } = await memberWithPosts();
      const [post] = kept;
      const blocked = 'blocked-groups.example';
      const uri = `https://${blocked}/users/olga`;
      await t.app.get(ActorsService).upsertRemote({
        type: 'person',
        uri,
        username: 'olga',
        domain: blocked,
        inboxUrl: `${uri}/inbox`,
        sharedInboxUrl: null,
        displayName: 'Ольга',
        summary: null,
        iconUrl: null,
        imageUrl: null,
        publicKeyPem: null,
      });
      const byOlga = {
        ...comment(post.url, 'Від Ольги', false),
        author: {
          uri,
          handle: `@olga@${blocked}`,
          name: 'Ольга',
          type: 'person',
        },
      };
      comments.set(post.url, [byOlga, comment(post.url, 'Від Івана', false)]);
      const blocks = t.app.get(FederationBlocks);
      const admin = { id: newId(), actorId: newId() } as User;
      await blocks.block(admin, blocked);
      try {
        const list = await http()
          .get(`/api/v1/posts/${post.id}/comments`)
          .set(olena.auth)
          .expect(200);
        expect(
          (list.body.items as { content: string }[]).map((c) => c.content),
        ).toEqual([expect.stringContaining('Від Івана')]);
        expect(
          await memberships().manager.query(
            `SELECT 1 FROM posts WHERE uri = $1`,
            [byOlga.uri],
          ),
        ).toEqual([]);
      } finally {
        await blocks.unblock(admin, blocked);
      }
    });

    it('edits no comment here on a post of the group’s server', async () => {
      const { olena, kept } = await memberWithPosts();
      const [post] = kept;
      const made = await http()
        .post(`/api/v1/posts/${post.id}/comments`)
        .set(olena.auth)
        .send({ content: 'Привіт' })
        .expect(201);
      expect(made.body.permissions.edit).toBe(false);
      const res = await http()
        .patch(`/api/v1/posts/${made.body.id}`)
        .set(olena.auth)
        .send({ content: 'Змінено' })
        .expect(403);
      expect(res.body.errorCode).toBe('FORBIDDEN');
      const stored = await memberships().manager.query(
        `SELECT content_source FROM posts WHERE id = $1`,
        [made.body.id],
      );
      expect(stored).toEqual([{ content_source: 'Привіт' }]);
    });

    it('logs what people here do on the group’s server', async () => {
      const { olena, kept } = await memberWithPosts();
      const [post] = kept;
      const record = vi.spyOn(t.app.get(ActivityLog), 'record');
      try {
        await http()
          .put(`/api/v1/posts/${post.id}/like`)
          .set(olena.auth)
          .expect(200);
        await http()
          .delete(`/api/v1/posts/${post.id}/like`)
          .set(olena.auth)
          .expect(200);
        const made = await http()
          .post(`/api/v1/posts/${post.id}/comments`)
          .set(olena.auth)
          .send({ content: 'Привіт' })
          .expect(201);
        await http()
          .delete(`/api/v1/posts/${made.body.id}`)
          .set(olena.auth)
          .expect(204);
        expect(record.mock.calls.map(([event]) => event)).toEqual(
          expect.arrayContaining([
            'post.liked',
            'post.unliked',
            'comment.created',
            'comment.deleted',
          ]),
        );
      } finally {
        record.mockRestore();
      }
    });

    it('takes back a like there for someone who may no longer read the post', async () => {
      const { g, olena, kept } = await memberWithPosts();
      const closed = (await feedOf(olena)).find((p) =>
        p.content.includes('For members'),
      ) as unknown as { id: string; url: string };
      expect(kept.some((p) => p.id === closed.id)).toBe(true);
      await http()
        .put(`/api/v1/posts/${closed.id}/like`)
        .set(olena.auth)
        .expect(200);
      // Someone else here keeps the post; Olena's copy of her membership goes.
      const bohdan = await registerUser(t);
      const own = (await copyOf(g, olena))!;
      const actors = t.app.get(ActorsService);
      await memberships().insert({
        id: newId(),
        groupActorId: own.groupActorId,
        memberActorId: (await actors.findLocal(bohdan.account.username))!.id,
        role: 'member',
        status: 'active',
        joinedAt: new Date(),
      });
      await memberships().delete({ id: own.id });
      await http()
        .delete(`/api/v1/posts/${closed.id}/like`)
        .set(olena.auth)
        .expect(404);
      expect(
        a.sent.some(
          (r) =>
            r.method === 'DELETE' &&
            r.path ===
              `/group-members-api/posts/like?uri=${encodeURIComponent(closed.url)}`,
        ),
      ).toBe(true);
      expect(liked.has(closed.url)).toBe(false);
    });

    it('keeps when a comment was edited there', async () => {
      const { olena, kept } = await memberWithPosts();
      const [post] = kept;
      const editedAt = new Date(Date.now() - 30_000).toISOString();
      comments.set(post.url, [
        { ...comment(post.url, 'Змінений', false), editedAt },
      ]);
      const list = await http()
        .get(`/api/v1/posts/${post.id}/comments`)
        .set(olena.auth)
        .expect(200);
      expect(list.body.items[0].editedAt).toBe(editedAt);
    });

    it('reads the membership again when its server leaves out posts for members', async () => {
      const { g, olena } = await memberWithPosts();
      // Removed there; the Remove never came.
      g.membership = null;
      const open = new Set(
        (g.posts as { uri: string; visibility: string }[])
          .filter((p) => p.visibility === 'public')
          .map((p) => p.uri),
      );
      a.answer('POST', '/group-members-api/posts/state', (_url, body) => ({
        status: 200,
        body: {
          items: (body as { uris: string[] }).uris
            .filter((uri) => open.has(uri))
            .map((uri) => ({ uri, likes: 0, comments: 0, liked: false })),
        },
      }));
      try {
        await http().get('/api/v1/feed').set(olena.auth).expect(200);
        await until(async () => (await copyOf(g, olena)) === null);
        expect(
          (await feedOf(olena)).some((p) => p.content.includes('For members')),
        ).toBe(false);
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

    it('forgets the posts for members when its server says the person only asks to join now', async () => {
      const { g, olena } = await memberWithPosts();
      g.membership = { role: 'member', status: 'pending', joinedAt: null };
      await view(g, olena).expect(200);
      expect((await copyOf(g, olena))?.status).toBe('pending');
      const [closed] = g.posts as { uri: string }[];
      expect(
        await memberships().manager.query(
          `SELECT 1 FROM posts WHERE uri = $1 AND deleted_at IS NULL`,
          [closed.uri],
        ),
      ).toEqual([]);
    });

    /** Post states as its server answers them: for its public posts alone (`g`'s), or for all. */
    const statesFor = (g: Group | null) => {
      const open = new Set(
        ((g?.posts ?? []) as { uri: string; visibility: string }[])
          .filter((p) => p.visibility === 'public')
          .map((p) => p.uri),
      );
      a.answer('POST', '/group-members-api/posts/state', (_url, body) => ({
        status: 200,
        body: {
          items: (body as { uris: string[] }).uris
            .filter((uri) => !g || open.has(uri))
            .map((uri) => ({
              uri,
              likes: 5 + (liked.has(uri) ? 1 : 0),
              comments: (comments.get(uri) ?? []).length,
              liked: liked.has(uri),
            })),
        },
      }));
    };

    it('keeps the membership when its server answers a 404 that isn’t its own', async () => {
      const { g, olena } = await memberWithPosts();
      // Its card, kept here once seen.
      await view(g, olena).expect(200);
      a.serveWith(`/group-members-api/groups/${g.slug}`, () => 404);
      try {
        const res = await view(g, olena).expect(200);
        expect(res.body.unreachable).toBe(true);
        expect((await copyOf(g, olena))?.status).toBe('active');
      } finally {
        a.serveWith(`/group-members-api/groups/${g.slug}`, () => card(g));
      }
    });

    it('drops the membership when its server no longer has the group, read again in the background', async () => {
      const { g, olena } = await memberWithPosts();
      statesFor(g);
      a.serveWith(
        `/group-members-api/groups/${g.slug}`,
        () =>
          new Reply(404, {
            statusCode: 404,
            errorCode: 'GROUP_NOT_FOUND',
            message: 'No',
          }),
      );
      try {
        await http().get('/api/v1/feed').set(olena.auth).expect(200);
        await until(async () => (await copyOf(g, olena)) === null);
      } finally {
        statesFor(null);
        a.serveWith(`/group-members-api/groups/${g.slug}`, () => card(g));
      }
    });

    it('brings back no membership removed while it was read again', async () => {
      const { g, olena } = await memberWithPosts();
      statesFor(g);
      const own = (await copyOf(g, olena))!;
      a.serveWith(`/group-members-api/groups/${g.slug}`, async () => {
        // Its Remove comes while the answer, older, is on its way.
        await memberships().delete({ id: own.id });
        return card(g);
      });
      const recheck = vi.spyOn(
        t.app.get(RemoteGroupsService) as unknown as {
          recheck: () => Promise<void>;
        },
        'recheck',
      );
      try {
        await http().get('/api/v1/feed').set(olena.auth).expect(200);
        await until(async () => recheck.mock.results.length > 0);
        await recheck.mock.results[0].value;
        expect(await copyOf(g, olena)).toBeNull();
      } finally {
        recheck.mockRestore();
        statesFor(null);
        a.serveWith(`/group-members-api/groups/${g.slug}`, () => card(g));
      }
    });

    it('shares a public post of the group, showing it under the share', async () => {
      const { olena } = await memberWithPosts();
      const open = (await feedOf(olena)).find((p) =>
        p.content.includes('For everyone'),
      ) as unknown as { id: string; url: string };
      const res = await http()
        .post(`/api/v1/posts/${open.id}/shares`)
        .set(olena.auth)
        .send({})
        .expect(201);
      expect(res.body.share.post).toMatchObject({ url: open.url });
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

    it('forgets the membership when the group’s server says the person is no longer a member', async () => {
      const { g, olena, kept } = await memberWithPosts();
      a.answer('POST', '/group-members-api/posts/comments', () => ({
        status: 403,
        body: { statusCode: 403, errorCode: 'NOT_A_MEMBER', message: 'No' },
      }));
      try {
        const res = await http()
          .post(`/api/v1/posts/${kept[0].id}/comments`)
          .set(olena.auth)
          .send({ content: 'Still here?' })
          .expect(403);
        expect(res.body.errorCode).toBe('NOT_A_MEMBER');
        expect(await copyOf(g, olena)).toBeNull();
        expect(
          (await feedOf(olena)).some((p) => p.content.includes('For members')),
        ).toBe(false);
      } finally {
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
    const base = () => t.app.get(ConfigService).get<string>('INSTANCE_URL')!;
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

    it('answers in time when pictures don’t come, and copies them once they do', async () => {
      const g = group();
      const paths = [1, 2, 3].map((n) => `/media/${g.slug}-slow-${n}.png`);
      for (const p of paths) {
        a.hang(p);
        a.serveBytes(p, await picture());
      }
      g.posts = [
        {
          ...(remotePost(g, '<p>Slow photos</p>', 'public') as object),
          media: paths.map((p) => image(p)),
        },
      ];
      const olena = await registerUser(t);
      const started = Date.now();
      const first = await http()
        .get(`/api/v1/walls/${encodeURIComponent(g.handle)}/posts`)
        .set(olena.auth)
        .expect(200);
      expect(Date.now() - started).toBeLessThan(12_000);
      expect(first.body.items[0].content).toContain('Slow photos');
      expect(first.body.items[0].media).toEqual([]);

      for (const p of paths) a.unhang(p);
      const later = await http()
        .get(`/api/v1/walls/${encodeURIComponent(g.handle)}/posts`)
        .set(olena.auth)
        .expect(200);
      expect(later.body.items[0].media).toHaveLength(3);
    }, 30_000);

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

    it('copies the pictures of a post once it can have them all', async () => {
      const g = group();
      const ok = `/media/${g.slug}-ok.png`;
      const slow = `/media/${g.slug}-later.png`;
      a.serveBytes(ok, await picture());
      a.serveBytes(slow, await picture());
      a.hang(slow);
      g.posts = [
        {
          ...remotePost(g, '<p>Two photos</p>', 'public'),
          media: [image(ok), image(slow)],
        },
      ];
      const olena = await registerUser(t);
      const wall = () =>
        http()
          .get(`/api/v1/walls/${encodeURIComponent(g.handle)}/posts`)
          .set(olena.auth);
      expect((await wall().expect(200)).body.items[0].media).toEqual([]);
      a.unhang(slow);
      expect((await wall().expect(200)).body.items[0].media).toHaveLength(2);
    }, 30_000);

    const pictureRows = async (uri: string) =>
      (
        await memberships().manager.query(
          `SELECT pm.position FROM post_media pm JOIN posts p ON p.id = pm.post_id
           WHERE p.uri = $1 ORDER BY pm.position`,
          [uri],
        )
      ).map((row: { position: number }) => row.position);

    it('copies the missing pictures of a kept post once when two pages ask at once', async () => {
      const g = group();
      const paths = [1, 2, 3].map((n) => `/media/${g.slug}-twice-${n}.png`);
      for (const p of paths) a.serveBytes(p, Buffer.from('not yet'));
      const post = {
        ...remotePost(g, '<p>Photos at once</p>', 'public'),
        media: paths.map((p) => image(p)),
      };
      g.posts = [post];
      const olena = await registerUser(t);
      const wall = () =>
        http()
          .get(`/api/v1/walls/${encodeURIComponent(g.handle)}/posts`)
          .set(olena.auth);
      expect((await wall().expect(200)).body.items[0].media).toEqual([]);
      for (const p of paths) a.serveBytes(p, await picture());
      const answers = await Promise.all([wall(), wall()]);
      expect(answers.map((res) => res.status)).toEqual([200, 200]);
      expect(await pictureRows(post.uri)).toEqual([0, 1, 2]);
    });

    it('copies the pictures of a new post for members once when two pages ask at once', async () => {
      const g = group();
      g.posts = [];
      g.membership = {
        role: 'member',
        status: 'active',
        joinedAt: new Date().toISOString(),
      };
      const olena = await registerUser(t);
      await view(g, olena).expect(200);
      const paths = [1, 2].map((n) => `/media/${g.slug}-members-${n}.png`);
      for (const p of paths) a.serveBytes(p, await picture());
      const post = {
        ...remotePost(g, '<p>For members, with photos</p>', 'members'),
        media: paths.map((p) => image(p)),
      };
      g.posts = [post];
      const wall = () =>
        http()
          .get(`/api/v1/walls/${encodeURIComponent(g.handle)}/posts`)
          .set(olena.auth);
      const answers = await Promise.all([wall(), wall()]);
      expect(answers.map((res) => res.status)).toEqual([200, 200]);
      expect(await pictureRows(post.uri)).toEqual([0, 1]);
    });
  });

  describe('what it keeps of the group’s posts', () => {
    const wallOf = (g: Group, person: Person) =>
      http()
        .get(`/api/v1/walls/${encodeURIComponent(g.handle)}/posts`)
        .set(person.auth);
    const rowOf = async (uri: string) =>
      (
        (await memberships().manager.query(
          `SELECT id, wall_actor_id, deleted_at, edited_at FROM posts WHERE uri = $1`,
          [uri],
        )) as {
          id: string;
          wall_actor_id: string;
          deleted_at: Date | null;
          edited_at: Date | null;
        }[]
      )[0];

    it('orders the posts it keeps by when they were written', async () => {
      const g = group();
      const olena = await registerUser(t);
      const hoursAgo = (hours: number) =>
        new Date(Date.now() - hours * 3_600_000).toISOString();
      const older = {
        ...remotePost(g, '<p>Older</p>', 'public'),
        createdAt: hoursAgo(2),
      };
      const newer = {
        ...remotePost(g, '<p>Newer</p>', 'public'),
        createdAt: hoursAgo(1),
      };
      g.posts = [newer, older];
      await wallOf(g, olena).expect(200);
      const own = await http()
        .post(`/api/v1/walls/${olena.account.username}/posts`)
        .set(olena.auth)
        .send({ content: 'Now' })
        .expect(201);
      const [o, n] = [await rowOf(older.uri), await rowOf(newer.uri)];
      expect(o.id < n.id).toBe(true);
      expect(n.id < (own.body.id as string)).toBe(true);
    });

    it('keeps when a post was edited there', async () => {
      const g = group();
      const olena = await registerUser(t);
      const editedAt = new Date(Date.now() - 30_000).toISOString();
      g.posts = [{ ...remotePost(g, '<p>Edited</p>', 'public'), editedAt }];
      const res = await wallOf(g, olena).expect(200);
      expect(res.body.items[0].editedAt).toBe(editedAt);
    });

    it('keeps a newer edit over an older page of its server', async () => {
      const g = group();
      const olena = await registerUser(t);
      const post = remotePost(g, '<p>Old words</p>', 'public');
      g.posts = [post];
      await wallOf(g, olena).expect(200);
      // An Update that came while the page was on its way.
      await memberships().manager.query(
        `UPDATE posts SET content_source = 'Newer words',
           content_html = '<p>Newer words</p>', edited_at = now() WHERE uri = $1`,
        [post.uri],
      );
      const res = await wallOf(g, olena).expect(200);
      expect(res.body.items[0].content).toContain('Newer words');
    });

    it('brings back no post deleted while its server was answering', async () => {
      const g = group();
      const olena = await registerUser(t);
      const post = remotePost(g, '<p>Deleted soon</p>', 'public');
      g.posts = [post];
      await wallOf(g, olena).expect(200);
      a.serveWith(`/group-members-api/groups/${g.slug}/posts`, async () => {
        // Its Delete comes while the page is on its way.
        await memberships().manager.query(
          `UPDATE posts SET deleted_at = now() WHERE uri = $1`,
          [post.uri],
        );
        return { items: [post], nextCursor: null };
      });
      const res = await wallOf(g, olena).expect(200);
      expect(res.body.items).toEqual([]);
      expect((await rowOf(post.uri)).deleted_at).not.toBeNull();
    });

    it('moves to the group’s wall a post of it kept on its author’s wall', async () => {
      const g = group();
      const olena = await registerUser(t);
      const ivan = await t.app.get(ActorsService).upsertRemote({
        type: 'person',
        uri: `${a.origin}/users/ivan`,
        username: 'ivan',
        domain: host(),
        inboxUrl: `${a.origin}/users/ivan/inbox`,
        sharedInboxUrl: null,
        displayName: 'Іван',
        summary: null,
        iconUrl: null,
        imageUrl: null,
        publicKeyPem: null,
      });
      // Kept before anyone here was a member, for someone following Ivan.
      const post = remotePost(g, '<p>Before anyone joined</p>', 'public');
      await t.app.get<Repository<Post>>(getRepositoryToken(Post)).insert({
        id: newId(),
        uri: post.uri,
        authorActorId: ivan.id,
        wallActorId: ivan.id,
        visibility: 'public',
        replyToPostId: null,
        contentSource: 'Before anyone joined',
        contentHtml: '<p>Before anyone joined</p>',
      });
      g.posts = [post];
      const res = await wallOf(g, olena).expect(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0].wall.url).toBe(g.id);
    });

    it('answers in time when the key of a member’s actor doesn’t come', async () => {
      const g = group();
      a.hang('/keys/slowkey');
      a.serve(
        '/users/slowkey',
        a.personAt('/users/slowkey', {
          preferredUsername: 'slowkey',
          publicKey: `${a.origin}/keys/slowkey`,
        }),
      );
      a.serveWith(`/group-members-api/groups/${g.slug}/members`, () => ({
        items: [
          {
            actor: {
              uri: `${a.origin}/users/slowkey`,
              handle: `@slowkey@${host()}`,
              name: null,
              type: 'person',
            },
            role: 'member',
            joinedAt: new Date().toISOString(),
          },
        ],
        nextCursor: null,
      }));
      const olena = await registerUser(t);
      const started = Date.now();
      await http()
        .get(`${path(g)}/members`)
        .set(olena.auth)
        .expect(200);
      expect(Date.now() - started).toBeLessThan(12_000);
    }, 30_000);
  });

  describe('what the group’s server may not do', () => {
    it('changes and shows no post of this server, or of another, through a page of its posts', async () => {
      const g = group();
      const olena = await registerUser(t);
      const own = (
        await http()
          .post(`/api/v1/walls/${olena.account.username}/posts`)
          .set(olena.auth)
          .send({ content: 'My own words' })
          .expect(201)
      ).body as { id: string; url: string };
      const elsewhere = `https://elsewhere.example/posts/${newId()}`;
      g.posts = [
        {
          ...(remotePost(g, '<p>Hacked</p>', 'public') as object),
          uri: own.url,
        },
        {
          ...(remotePost(g, '<p>Not theirs</p>', 'public') as object),
          uri: elsewhere,
        },
        {
          ...(remotePost(g, '<p>By someone else</p>', 'public') as object),
          author: {
            uri: 'https://elsewhere.example/users/zed',
            handle: '@zed@elsewhere.example',
            name: 'Zed',
            type: 'person',
          },
        },
        remotePost(g, '<p>Fine</p>', 'public'),
      ];
      const res = await http()
        .get(`/api/v1/walls/${encodeURIComponent(g.handle)}/posts`)
        .set(olena.auth)
        .expect(200);
      expect(
        (res.body.items as { content: string }[]).map((p) => p.content),
      ).toEqual([expect.stringContaining('Fine')]);
      const mine = await http()
        .get(`/api/v1/posts/${own.id}`)
        .set(olena.auth)
        .expect(200);
      expect(mine.body.content).toContain('My own words');
      expect(
        await memberships().manager.query(
          `SELECT 1 FROM posts WHERE uri = $1`,
          [elsewhere],
        ),
      ).toEqual([]);
    });

    it('names the group by its address, not by what its server says', async () => {
      const g = group();
      a.serveWith(`/group-members-api/groups/${g.slug}`, () => ({
        ...card(g),
        slug: 'kyiv_cats',
        handle: 'kyiv_cats',
      }));
      const olena = await registerUser(t);
      const res = await view(g, olena).expect(200);
      expect(res.body.slug).toBe(g.handle);
      expect(res.body.handle).toBe(g.handle);
    });

    it('shows a group as last known while its server is asked too often', async () => {
      const g = group();
      const olena = await registerUser(t);
      g.membership = {
        role: 'member',
        status: 'active',
        joinedAt: new Date().toISOString(),
      };
      await view(g, olena).expect(200);
      const api = `/group-members-api/groups/${g.slug}`;
      a.serveWith(
        api,
        () =>
          new Reply(429, {
            statusCode: 429,
            errorCode: 'TOO_MANY_REQUESTS',
            message: 'Slow down',
          }),
      );
      const res = await view(g, olena).expect(200);
      expect(res.body).toMatchObject({ handle: g.handle, unreachable: true });
    });

    it('takes no card past the limits of a group here', async () => {
      const g = group();
      a.serveWith(`/group-members-api/groups/${g.slug}`, () => ({
        ...card(g),
        name: 'x'.repeat(81),
      }));
      const olena = await registerUser(t);
      await view(g, olena).expect(502);
    });
  });

  describe('asking other servers, as often as a person may', () => {
    let limited: TestApp;

    beforeAll(async () => {
      limited = await createTestApp({ throttle: true });
    });

    afterAll(async () => {
      await limited.app.close();
    });

    it('lets a moderator go through the lists of a group there more often, and counts an invitation to it by name', async () => {
      const olena = await registerUser(limited);
      const there = `/api/v1/groups/${encodeURIComponent(`@nobody@${host()}`)}`;
      const list = () => limited.http().get(`${there}/members`).set(olena.auth);
      for (let n = 0; n < 120; n++) expect((await list()).status).not.toBe(429);
      await list().expect(429);
      const invite = () =>
        limited
          .http()
          .post(`${there}/invitations`)
          .set(olena.auth)
          .send({ handle: 'taras' });
      for (let n = 0; n < 30; n++)
        expect((await invite()).status).not.toBe(429);
      await invite().expect(429);
    }, 20_000);

    it('asks about 30 addresses of other servers a minute per person, and leaves groups here alone', async () => {
      const olena = await registerUser(limited);
      const ask = (n: number) =>
        limited
          .http()
          .get(`/api/v1/groups/${encodeURIComponent(`@nobody${n}@${host()}`)}`)
          .set(olena.auth);
      for (let n = 0; n < 30; n++) expect((await ask(n)).status).not.toBe(429);
      const res = await ask(30).expect(429);
      expect(res.body.errorCode).toBe('TOO_MANY_REQUESTS');
      expect(a.gets.some((r) => r.path.includes('nobody30'))).toBe(false);
      // Another person asks as before.
      const bohdan = await registerUser(limited);
      expect((await ask(31).set(bohdan.auth)).status).not.toBe(429);
      // A group here is not another server's.
      const slug = `here_${process.pid}`;
      await limited
        .http()
        .post('/api/v1/groups')
        .set(olena.auth)
        .send({ slug, name: 'Here' })
        .expect(201);
      await limited
        .http()
        .get(`/api/v1/groups/${slug}`)
        .set(olena.auth)
        .expect(200);
    });
  });
});
