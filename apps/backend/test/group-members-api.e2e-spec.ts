import { getRepositoryToken } from '@nestjs/typeorm';
import sharp from 'sharp';
import type { Repository } from 'typeorm';
import { Actor } from '../src/actors/actor.entity.js';
import { GroupMember } from '../src/groups/group-member.entity.js';
import { newId } from '../src/common/ids.js';
import { RelayedWrites } from '../src/federation/relayed-writes.js';
import { PostLike } from '../src/posts/post-like.entity.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { remoteHandle, signedApi } from './support/remote-friends.js';
import { geotaggedJpeg } from './support/images.js';
import { phoneVideo } from './support/videos.js';
import { RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;
type Card = {
  slug: string;
  name: string;
  joinPolicy: string;
  counts: { members: number; posts: number };
  membership: { status: string; role: string } | null;
  permissions: { comment: boolean; seeMembers: boolean };
};
type RemotePost = { uri: string; visibility: string; contentHtml: string };

/**
 * The API between Pletyvo servers, as a group's server (A) answers it: a
 * person of another server (the remote server's actor, Olena on B) reads,
 * joins, leaves, likes and comments, their server signing each request.
 */
describe('The API between servers for group members (e2e)', () => {
  let t: TestApp;
  let b: RemoteServer;
  let older: RemoteServer;
  let slugs = 0;

  beforeAll(async () => {
    t = await createTestApp();
    [b, older] = await Promise.all([
      RemoteServer.start(),
      RemoteServer.start(),
    ]);
    b.speaksPletyvo();
    older.speaksPletyvo({ groupMembers: false });
  });

  afterAll(async () => {
    await Promise.all([b.stop(), older.stop()]);
    await t.app.close();
  });

  const http = () => t.http();
  /** A signed request of the API; `.expect(status)` checks its status, as supertest's does. */
  const api = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: object,
    server: RemoteServer = b,
  ) => ({
    expect: async (status: number) => {
      const res = await signedApi(
        t,
        server,
        method,
        `/group-members-api${path}`,
        body,
      );
      if (res.status !== status) {
        throw new Error(
          `${method} ${path}: expected ${status}, got ${res.status} ${JSON.stringify(res.body)}`,
        );
      }
      return res;
    },
  });

  /** A group, with a public and a members-only post by its owner. */
  const group = async (
    fields: Record<string, unknown> = {},
  ): Promise<{ owner: Person; slug: string; open: string; closed: string }> => {
    const owner = await registerUser(t);
    const slug = `api_${process.pid}_${++slugs}`;
    await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: `Group ${slug}`, joinPolicy: 'invite', ...fields })
      .expect(201);
    const write = async (content: string, visibility: string) =>
      (
        await http()
          .post(`/api/v1/walls/${slug}/posts`)
          .set(owner.auth)
          .send({ content, visibility })
          .expect(201)
      ).body.url as string;
    return {
      owner,
      slug,
      open: await write('For everyone', 'public'),
      closed: await write('For members', 'followers'),
    };
  };
  const invite = (owner: Person, slug: string, server: RemoteServer = b) =>
    http()
      .post(`/api/v1/groups/${slug}/invitations`)
      .set(owner.auth)
      .send({ handle: remoteHandle(server) })
      .expect(201);
  const member = async (fields: Record<string, unknown> = {}) => {
    const g = await group(fields);
    await invite(g.owner, g.slug);
    await api('POST', `/groups/${g.slug}/join`).expect(200);
    return g;
  };
  const uris = (res: { body: { items: RemotePost[] } }) =>
    res.body.items.map((p) => p.uri);

  describe('who may ask', () => {
    it('answers nobody whose server did not sign', async () => {
      const { slug } = await group();
      const res = await http()
        .get(`/group-members-api/groups/${slug}`)
        .expect(401);
      expect(res.body.errorCode).toBe('SIGNATURE_REQUIRED');
      await http()
        .post(`/group-members-api/groups/${slug}/join`)
        .send({})
        .expect(401);
    });

    it('keeps its answers out of shared caches', async () => {
      const { slug } = await group();
      const res = await api('GET', `/groups/${slug}`).expect(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
    });

    it('answers no actor of another server but a person with an address', async () => {
      const { slug } = await group({ joinPolicy: 'open' });
      b.serve(
        '/groups/club',
        b.personAt('/groups/club', {
          type: 'Group',
          preferredUsername: 'club',
        }),
      );
      b.serve(
        '/nameless',
        b.personAt('/nameless', { preferredUsername: null }),
      );
      for (const keyId of [
        `${b.origin}/groups/club#main-key`,
        `${b.origin}/nameless#main-key`,
      ]) {
        const res = await signedApi(
          t,
          b,
          'POST',
          `/group-members-api/groups/${slug}/join`,
          {},
          keyId,
        );
        expect(res.status).toBe(401);
        expect(res.body.errorCode).toBe('SIGNATURE_REQUIRED');
      }
      const card = await api('GET', `/groups/${slug}`).expect(200);
      expect((card.body as Card).counts.members).toBe(1);
    });

    it('says when there is no such group', async () => {
      const res = await api('GET', '/groups/no_such_group_here').expect(404);
      expect(res.body.errorCode).toBe('GROUP_NOT_FOUND');
    });
  });

  describe('reading a group', () => {
    it('shows someone not in it the group, and its public posts only', async () => {
      const { slug, open, closed } = await group();
      const card = (await api('GET', `/groups/${slug}`).expect(200))
        .body as Card;
      expect(card).toMatchObject({
        slug,
        joinPolicy: 'invite',
        membership: null,
        permissions: { comment: false },
      });
      const posts = await api('GET', `/groups/${slug}/posts`).expect(200);
      expect(uris(posts)).toEqual([open]);
      expect(uris(posts)).not.toContain(closed);
    });

    it('still answers a wall_only post of the group to someone of another server', async () => {
      const { owner, slug } = await group();
      const wallOnly = (
        await http()
          .post(`/api/v1/walls/${slug}/posts`)
          .set(owner.auth)
          .send({ content: 'On the wall only', visibility: 'wall_only' })
          .expect(201)
      ).body.url as string;
      const posts = await api('GET', `/groups/${slug}/posts`).expect(200);
      expect(posts.body.items).toContainEqual(
        expect.objectContaining({ uri: wallOnly, visibility: 'wall_only' }),
      );
    });

    it('shows a member the posts for members too, newest first, in pages', async () => {
      const { slug, open, closed } = await member();
      const card = (await api('GET', `/groups/${slug}`).expect(200))
        .body as Card;
      expect(card).toMatchObject({
        membership: { status: 'active', role: 'member' },
        permissions: { comment: true, seeMembers: true },
        counts: { members: 2, posts: 2 },
      });
      const page = await api('GET', `/groups/${slug}/posts?limit=1`).expect(
        200,
      );
      expect(uris(page)).toEqual([closed]);
      expect(page.body.items[0].visibility).toBe('members');
      const next = await api(
        'GET',
        `/groups/${slug}/posts?limit=1&cursor=${page.body.nextCursor}`,
      ).expect(200);
      expect(uris(next)).toEqual([open]);
      expect(next.body.items[0].visibility).toBe('public');
      expect(next.body.nextCursor).toBeNull();
    });

    it('names the membership, as joining did', async () => {
      const { slug } = await member();
      const joined = await api('POST', `/groups/${slug}/join`, {}).expect(200);
      const card = await api('GET', `/groups/${slug}`).expect(200);
      expect(joined.body.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(card.body.membership).toEqual(joined.body);
    });

    it('still opens a group hidden from search', async () => {
      const { owner, slug } = await group();
      await http()
        .patch(`/api/v1/groups/${slug}`)
        .set(owner.auth)
        .send({ hiddenFromSearch: true })
        .expect(200);
      await api('GET', `/groups/${slug}`).expect(200);
    });

    it('lists the members, unless the group hides them', async () => {
      const { owner, slug } = await member();
      const list = await api('GET', `/groups/${slug}/members`).expect(200);
      expect(
        (list.body.items as { actor: { handle: string } }[]).map(
          (m) => m.actor.handle,
        ),
      ).toEqual(expect.arrayContaining([remoteHandle(b)]));
      await http()
        .patch(`/api/v1/groups/${slug}`)
        .set(owner.auth)
        .send({ membersHidden: true })
        .expect(200);
      const hidden = await api('GET', `/groups/${slug}/members`).expect(403);
      expect(hidden.body.errorCode).toBe('MEMBERS_HIDDEN');
    });
  });

  describe('joining and leaving', () => {
    it('accepts an invitation by joining', async () => {
      const { owner, slug } = await group();
      await invite(owner, slug);
      const res = await api('POST', `/groups/${slug}/join`).expect(200);
      expect(res.body).toMatchObject({ status: 'active', role: 'member' });
      const members = await http()
        .get(`/api/v1/groups/${slug}/members`)
        .set(owner.auth)
        .expect(200);
      expect(
        (members.body.items as { actor: { handle: string } }[]).map(
          (m) => m.actor.handle,
        ),
      ).toContain(remoteHandle(b));
    });

    it('keeps out who has no invitation to a group one joins by invitation', async () => {
      const { slug } = await group();
      const res = await api('POST', `/groups/${slug}/join`).expect(403);
      expect(res.body.errorCode).toBe('INVITE_ONLY');
    });

    it('asks to join a group that approves each request, and tells its moderators', async () => {
      const { owner, slug } = await group({ joinPolicy: 'request' });
      const res = await api('POST', `/groups/${slug}/join`).expect(200);
      expect(res.body.status).toBe('pending');
      const pending = await http()
        .get(`/api/v1/groups/${slug}/members`)
        .query({ status: 'pending' })
        .set(owner.auth)
        .expect(200);
      expect(pending.body.items).toHaveLength(1);
    });

    it('joins an open group at once', async () => {
      const { slug } = await group({ joinPolicy: 'open' });
      expect(
        (await api('POST', `/groups/${slug}/join`).expect(200)).body.status,
      ).toBe('active');
    });

    it('keeps a banned person out', async () => {
      const { owner, slug } = await member({ joinPolicy: 'open' });
      await http()
        .patch(
          `/api/v1/groups/${slug}/members/${encodeURIComponent(remoteHandle(b))}`,
        )
        .set(owner.auth)
        .send({ status: 'banned' })
        .expect(200);
      const res = await api('POST', `/groups/${slug}/join`).expect(403);
      expect(res.body.errorCode).toBe('BANNED_FROM_GROUP');
      await api('GET', `/groups/${slug}/posts`).expect(200);
    });

    it('refuses someone of a server that does not take group members', async () => {
      const { slug } = await group({ joinPolicy: 'open' });
      const res = await api('POST', `/groups/${slug}/join`, {}, older).expect(
        422,
      );
      expect(res.body.errorCode).toBe('REMOTE_GROUPS_UNSUPPORTED');
    });

    it('leaves, and then reads the public posts only', async () => {
      const { slug, open } = await member();
      await api('POST', `/groups/${slug}/leave?expect=active`).expect(204);
      expect(
        uris(await api('GET', `/groups/${slug}/posts`).expect(200)),
      ).toEqual([open]);
    });

    it('leaves nothing when the membership changed meanwhile', async () => {
      const { slug } = await member();
      const res = await api(
        'POST',
        `/groups/${slug}/leave?expect=invited`,
      ).expect(409);
      expect(res.body.errorCode).toBe('MEMBERSHIP_CHANGED');
    });

    it('turns an invitation down', async () => {
      const { owner, slug } = await group();
      await invite(owner, slug);
      await api('POST', `/groups/${slug}/leave?expect=invited`).expect(204);
      const invited = await http()
        .get(`/api/v1/groups/${slug}/members`)
        .query({ status: 'invited' })
        .set(owner.auth)
        .expect(200);
      expect(invited.body.items).toEqual([]);
    });
  });

  describe('likes and comments', () => {
    const state = async (postUris: string[]) =>
      (await api('POST', '/posts/state', { uris: postUris }).expect(200)).body
        .items as {
        uri: string;
        likes: number;
        comments: number;
        liked: boolean;
      }[];
    const like = (uri: string) =>
      api('PUT', `/posts/like?uri=${encodeURIComponent(uri)}`);
    const unlike = (uri: string) =>
      api('DELETE', `/posts/like?uri=${encodeURIComponent(uri)}`);

    it('deletes their own comment on a post whose author hid their profile since', async () => {
      const g = await member();
      const made = await api('POST', '/posts/comments', {
        uri: g.open,
        content: 'Mine',
      }).expect(201);
      await http()
        .patch('/api/v1/profiles/me/settings')
        .set(g.owner.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);
      await api(
        'DELETE',
        `/comments?uri=${encodeURIComponent(made.body.uri as string)}`,
      ).expect(204);
    });

    it('takes no comment whose words are only invisible characters', async () => {
      const g = await member();
      const res = await api('POST', '/posts/comments', {
        uri: g.open,
        content: '\u200B',
      }).expect(400);
      expect(res.body.errorCode).toBe('VALIDATION_FAILED');
    });

    it('shows only the name of people here who show their profile to people here only', async () => {
      const g = await member();
      const hidden = await registerUser(t);
      await http()
        .post(`/api/v1/groups/${g.slug}/invitations`)
        .set(g.owner.auth)
        .send({ handle: hidden.account.username })
        .expect(201);
      await http()
        .post(`/api/v1/groups/${g.slug}/join`)
        .set(hidden.auth)
        .expect(200);
      await http()
        .patch('/api/v1/profiles/me/settings')
        .set(hidden.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);
      const theirs = (
        await http()
          .post(`/api/v1/walls/${g.slug}/posts`)
          .set(hidden.auth)
          .send({ content: 'Hidden words', visibility: 'public' })
          .expect(201)
      ).body.url as string;
      const openId = (
        await http().get(`/api/v1/walls/${g.slug}/posts`).set(g.owner.auth)
      ).body.items.find((p: { url: string }) => p.url === g.open).id as string;
      await http()
        .post(`/api/v1/posts/${openId}/comments`)
        .set(hidden.auth)
        .send({ content: 'Hidden comment' })
        .expect(201);

      const wall = await api('GET', `/groups/${g.slug}/posts`).expect(200);
      expect(uris(wall)).not.toContain(theirs);
      expect(uris(wall)).toContain(g.open);
      const comments = await api(
        'GET',
        `/posts/comments?uri=${encodeURIComponent(g.open)}`,
      ).expect(200);
      expect(
        (comments.body.items as { contentHtml: string }[]).map(
          (c) => c.contentHtml,
        ),
      ).not.toContainEqual(expect.stringContaining('Hidden comment'));
      const members = await api('GET', `/groups/${g.slug}/members`).expect(200);
      // Their name, as their actor document shows other servers.
      expect(
        (members.body.items as { actor: { handle: string } }[]).map(
          (m) => m.actor.handle,
        ),
      ).toContainEqual(expect.stringContaining(hidden.account.username));
      expect((await state([theirs])).map((p) => p.uri)).toEqual([]);
      await like(theirs).expect(404);
    });

    it('likes and unlikes as a member, counted with everyone else', async () => {
      const { owner, closed } = await member();
      const id = closed.split('/').pop()!;
      await http().put(`/api/v1/posts/${id}/like`).set(owner.auth).expect(200);
      expect((await like(closed).expect(200)).body).toMatchObject({
        likes: 2,
        liked: true,
      });
      expect(await state([closed])).toEqual([
        {
          uri: closed,
          likes: 2,
          comments: 0,
          liked: true,
          commentsFromAskingServer: 0,
          writtenBy: null,
          pinned: false,
          permissions: { edit: false, delete: false, pin: false },
        },
      ]);
      // Liking twice is still one like.
      await like(closed).expect(200);
      expect((await unlike(closed).expect(200)).body).toMatchObject({
        likes: 1,
        liked: false,
      });
    });

    it('gives a comment’s reactions, and who reacted but those who hide their profile', async () => {
      const g = await member();
      const id = g.closed.split('/').pop()!;
      const said = (
        await http()
          .post(`/api/v1/posts/${id}/comments`)
          .set(g.owner.auth)
          .send({ content: 'React to me' })
          .expect(201)
      ).body as { id: string };
      const hidden = await registerUser(t);
      await http()
        .post(`/api/v1/groups/${g.slug}/invitations`)
        .set(g.owner.auth)
        .send({ handle: hidden.account.username })
        .expect(201);
      await http()
        .post(`/api/v1/groups/${g.slug}/join`)
        .set(hidden.auth)
        .expect(200);
      for (const person of [g.owner, hidden])
        await http()
          .put(`/api/v1/posts/${said.id}/reaction`)
          .set(person.auth)
          .send({ emoji: '🔥' })
          .expect(200);
      await http()
        .patch('/api/v1/profiles/me/settings')
        .set(hidden.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);
      const [comment] = (
        await api(
          'GET',
          `/posts/comments?uri=${encodeURIComponent(g.closed)}`,
        ).expect(200)
      ).body.items as { uri: string; reactions: object[] }[];
      const reactions = [
        { emoji: '🔥', count: 2, mine: false, fromAskingServer: 0 },
      ];
      expect(comment.reactions).toEqual(reactions);
      const who = (uri: string, server = b) =>
        api(
          'GET',
          `/comments/reactions?uri=${encodeURIComponent(uri)}`,
          undefined,
          server,
        );
      expect((await who(comment.uri).expect(200)).body).toMatchObject({
        reactions,
        items: [
          {
            actor: {
              handle: expect.stringContaining(g.owner.account.username),
            },
            emoji: '🔥',
          },
        ],
        nextCursor: null,
      });
      // Of a comment only, and only for who may read it.
      await who(g.closed).expect(404);
      await who(comment.uri, older).expect(404);
    });

    it('says nothing of a post the person may not read', async () => {
      const { closed } = await group();
      await like(closed).expect(404);
      expect(await state([closed])).toEqual([]);
    });

    it('answers the state of many posts at once, leaving out what it may not show', async () => {
      const { open, closed } = await member();
      const other = await group();
      const items = await state([
        open,
        closed,
        other.closed,
        'https://x.example/p/1',
      ]);
      expect(items.map((i) => i.uri).sort()).toEqual([open, closed].sort());
    });

    it('takes no more than 50 posts at a time', async () => {
      await api('POST', '/posts/state', {
        uris: Array.from({ length: 51 }, (_, i) => `https://x.example/p/${i}`),
      }).expect(400);
    });

    it('comments as a member; the post’s author is told; everyone reads it', async () => {
      const { owner, closed } = await member();
      const made = await api('POST', '/posts/comments', {
        uri: closed,
        content: 'Привіт з іншого сервера',
      }).expect(201);
      expect(made.body).toMatchObject({
        postUri: closed,
        mine: true,
        author: { handle: remoteHandle(b) },
      });
      expect(made.body.contentHtml).toContain('Привіт з іншого сервера');

      const listed = await api(
        'GET',
        `/posts/comments?uri=${encodeURIComponent(closed)}`,
      ).expect(200);
      expect(listed.body.items.map((c: { uri: string }) => c.uri)).toEqual([
        made.body.uri,
      ]);
      expect((await state([closed]))[0].comments).toBe(1);

      const notifications = await http()
        .get('/api/v1/notifications')
        .set(owner.auth)
        .expect(200);
      expect(
        (notifications.body.items as { type: string }[]).map((n) => n.type),
      ).toContain('comment');
    });

    it('answers a comment under the same post, naming whom it answers', async () => {
      const { owner, closed } = await member();
      const id = closed.split('/').pop()!;
      const theirs = await http()
        .post(`/api/v1/posts/${id}/comments`)
        .set(owner.auth)
        .send({ content: 'Питання' })
        .expect(201);
      const uri = `${new URL(closed).origin}/posts/${theirs.body.id}`;
      const made = await api('POST', '/posts/comments', {
        uri: closed,
        replyTo: uri,
        content: 'Відповідь',
      }).expect(201);
      expect(made.body.replyTo).toMatchObject({
        uri,
        author: { handle: theirs.body.author.handle },
      });
      const listed = await api(
        'GET',
        `/posts/comments?uri=${encodeURIComponent(closed)}`,
      ).expect(200);
      expect(listed.body.items).toMatchObject([
        { uri: made.body.uri, replyTo: { uri } },
        { uri, replyTo: null },
      ]);
      await vi.waitFor(async () => {
        const { body } = await http()
          .get('/api/v1/notifications')
          .set(owner.auth)
          .expect(200);
        const types = (body.items as { type: string }[]).map((n) => n.type);
        expect(types).toContain('reply');
        expect(types).not.toContain('comment');
      });
      // The post itself is no comment to answer.
      await api('POST', '/posts/comments', {
        uri: closed,
        replyTo: closed,
        content: 'Ні',
      }).expect(404);
    });

    it('comments on no group post as someone not in the group', async () => {
      const { open } = await group();
      const res = await api('POST', '/posts/comments', {
        uri: open,
        content: 'Hello',
      }).expect(403);
      expect(res.body.errorCode).toBeDefined();
    });

    it('deletes their own comment, not someone else’s', async () => {
      const { owner, closed } = await member();
      const mine = await api('POST', '/posts/comments', {
        uri: closed,
        content: 'Mine',
      }).expect(201);
      const id = closed.split('/').pop()!;
      await http()
        .post(`/api/v1/posts/${id}/comments`)
        .set(owner.auth)
        .send({ content: 'Theirs' })
        .expect(201);
      const both = await api(
        'GET',
        `/posts/comments?uri=${encodeURIComponent(closed)}`,
      ).expect(200);
      const theirs = (both.body.items as { uri: string; mine: boolean }[]).find(
        (c) => !c.mine,
      )!;
      await api(
        'DELETE',
        `/comments?uri=${encodeURIComponent(theirs.uri)}`,
      ).expect(403);
      await api(
        'DELETE',
        `/comments?uri=${encodeURIComponent(mine.body.uri)}`,
      ).expect(204);
      const listed = await api(
        'GET',
        `/posts/comments?uri=${encodeURIComponent(closed)}`,
      ).expect(200);
      expect(listed.body.items).toHaveLength(1);
    });

    it('likes and comments only posts on a group’s wall', async () => {
      const someone = await registerUser(t);
      const own = await http()
        .post(`/api/v1/walls/${someone.account.username}/posts`)
        .set(someone.auth)
        .send({ content: 'On my wall' })
        .expect(201);
      await like(own.body.url).expect(404);
      await api('POST', '/posts/comments', {
        uri: own.body.url,
        content: 'Hello',
      }).expect(404);
      // Read, as the API for people leaves to these routes
      // (test/people-api.e2e-spec.ts).
      await api(
        'GET',
        `/posts/comments?uri=${encodeURIComponent(own.body.url)}`,
      ).expect(200);
    });

    it('sends nothing to other servers in the name of a person of another server', async () => {
      const { closed } = await member();
      await like(closed).expect(200);
      const comment = await api('POST', '/posts/comments', {
        uri: closed,
        content: 'A comment to like',
      }).expect(201);
      // Another person of the same server likes it: no Like is made here for them.
      await api(
        'PUT',
        `/posts/like?uri=${encodeURIComponent(comment.body.uri)}`,
        undefined,
      ).expect(200);
      const likes = t.app.get<Repository<PostLike>>(
        getRepositoryToken(PostLike),
      );
      const rows = await likes.find({ where: {} });
      const remoteLikes = rows.filter((row) => row.uri !== null);
      expect(
        remoteLikes.filter((row) => row.uri!.includes('/users/remote')),
      ).toEqual([]);
    });
  });

  describe('writing', () => {
    const at = (path: string, uri: string) =>
      `${path}?uri=${encodeURIComponent(uri)}`;
    const write = (slug: string, body: object) =>
      api('POST', `/groups/${slug}/posts`, { visibility: 'members', ...body });
    /** Gives Olena on B a role here, which no route does yet. */
    const promote = async (slug: string, role: 'moderator') => {
      const actors = t.app.get<Repository<Actor>>(getRepositoryToken(Actor));
      const members = t.app.get<Repository<GroupMember>>(
        getRepositoryToken(GroupMember),
      );
      const [, name, domain] = remoteHandle(b).split('@');
      const olena = await actors.findOneByOrFail({ username: name, domain });
      const { affected } = await members.update(
        {
          groupActorId: (
            await actors.findOneByOrFail({ username: slug, type: 'group' })
          ).id,
          memberActorId: olena.id,
        },
        { role },
      );
      expect(affected).toBe(1);
    };
    const groupUri = async (slug: string) =>
      (await api('GET', `/groups/${slug}`).expect(200)).body.uri as string;

    it('takes nothing unsigned', async () => {
      const { slug, open } = await member();
      const base = '/group-members-api';
      for (const req of [
        http()
          .post(`${base}/groups/${slug}/posts`)
          .send({ content: 'No', visibility: 'members' }),
        http()
          .patch(`${base}${at('/posts', open)}`)
          .send({ content: 'No' }),
        http().delete(`${base}${at('/posts', open)}`),
        http().put(`${base}${at('/posts/pin', open)}`),
        http().delete(`${base}${at('/posts/pin', open)}`),
        http()
          .put(`${base}${at('/comments/reaction', open)}`)
          .send({ emoji: '🔥' }),
        http().delete(`${base}${at('/comments/reaction', open)}`),
      ])
        expect((await req.expect(401)).body.errorCode).toBe(
          'SIGNATURE_REQUIRED',
        );
    });

    it('posts as a member, for members, and people here read it', async () => {
      const { owner, slug } = await member();
      const made = await write(slug, { content: 'Hello from B' }).expect(201);
      expect(made.body).toMatchObject({
        author: { handle: remoteHandle(b) },
        visibility: 'members',
        writtenBy: null,
        permissions: { edit: true, delete: true, pin: false },
      });
      const wall = await http()
        .get(`/api/v1/walls/${slug}/posts`)
        .set(owner.auth)
        .expect(200);
      expect(wall.body.items[0]).toMatchObject({
        url: made.body.uri,
        text: 'Hello from B',
        visibility: 'followers',
      });
    });

    it('takes no post from who is no member, nor where only admins post', async () => {
      const outside = await group();
      expect(
        (await write(outside.slug, { content: 'Hi' }).expect(403)).body
          .errorCode,
      ).toBe('NOT_A_MEMBER');
      const closed = await member({ postPolicy: 'admins' });
      expect(
        (await write(closed.slug, { content: 'Hi' }).expect(403)).body
          .errorCode,
      ).toBe('WALL_CLOSED');
    });

    it('edits and deletes their own post and comment, not someone else’s', async () => {
      const { slug, open } = await member();
      const mine = (await write(slug, { content: 'Frist' }).expect(201)).body
        .uri as string;
      const edited = await api('PATCH', at('/posts', mine), {
        content: 'First',
      }).expect(200);
      expect(edited.body.contentHtml).toContain('First');
      expect(edited.body.editedAt).not.toBeNull();
      const comment = (
        await api('POST', '/posts/comments', {
          uri: mine,
          content: 'Commnet',
        }).expect(201)
      ).body;
      expect(comment.permissions).toEqual({ edit: true, delete: true });
      expect(
        (
          await api('PATCH', at('/posts', comment.uri), {
            content: 'Comment',
          }).expect(200)
        ).body.contentHtml,
      ).toContain('Comment');
      await api('PATCH', at('/posts', open), { content: 'Mine now' }).expect(
        403,
      );
      await api('DELETE', at('/posts', open)).expect(403);
      await api('DELETE', at('/posts', mine)).expect(204);
      expect(
        uris(await api('GET', `/groups/${slug}/posts`).expect(200)),
      ).not.toContain(mine);
    });

    it('sends what they write, as the group, to the servers of its other members', async () => {
      const c = await RemoteServer.start();
      try {
        c.speaksPletyvo();
        const { owner, slug } = await member();
        await invite(owner, slug, c);
        await api('POST', `/groups/${slug}/join`, undefined, c).expect(200);
        const sender = await groupUri(slug);
        type Sent = { type: string; actor: string; object: { id: string } };
        const about = (type: string, uri: string) => (a: { type: string }) =>
          a.type === type && (a as unknown as Sent).object?.id === uri;
        for (const visibility of ['public', 'members']) {
          const mine = (
            await write(slug, { content: 'Frist', visibility }).expect(201)
          ).body.uri as string;
          const create = await c.waitFor(about('Create', mine));
          expect(create).toMatchObject({
            actor: sender,
            object: { attributedTo: b.actorId },
          });
          expect(
            JSON.stringify(create).includes('activitystreams#Public') ||
              JSON.stringify(create).includes('as:Public'),
          ).toBe(visibility === 'public');
          expect(
            c.posts.find(({ activity }) => activity.id === create.id)?.signedBy,
          ).toContain(sender);
          await api('PATCH', at('/posts', mine), { content: 'First' }).expect(
            200,
          );
          const update = await c.waitFor(about('Update', mine));
          expect(update.actor).toBe(sender);
          expect(JSON.stringify(update.object)).toContain('First');
          // By a moderator here: their own server is told too.
          const id = mine.split('/').pop()!;
          await http()
            .delete(`/api/v1/posts/${id}`)
            .set(owner.auth)
            .expect(204);
          for (const server of [b, c])
            expect((await server.waitFor(about('Delete', mine))).actor).toBe(
              sender,
            );
        }
      } finally {
        await c.stop();
      }
    });

    it('writes as the group and pins that as a moderator only', async () => {
      const { slug, open } = await member();
      const as = await groupUri(slug);
      const refused = await write(slug, { content: 'We', as }).expect(403);
      expect(refused.body.errorCode).toBe('CANNOT_POST_AS');
      await promote(slug, 'moderator');
      const made = await write(slug, { content: 'We', as }).expect(201);
      expect(made.body).toMatchObject({
        author: { uri: as },
        writtenBy: { actor: { handle: remoteHandle(b) } },
        permissions: { edit: true, delete: true, pin: true },
      });
      const uri = made.body.uri as string;
      expect(
        (await api('PUT', at('/posts/pin', uri)).expect(200)).body.pinned,
      ).toBe(true);
      expect(
        (await api('DELETE', at('/posts/pin', uri)).expect(200)).body.pinned,
      ).toBe(false);
      // What someone wrote as themselves is pinned by nobody, but goes by a moderator.
      expect(
        (await api('PUT', at('/posts/pin', open)).expect(403)).body.errorCode,
      ).toBe('NOT_PINNABLE');
      await api('DELETE', at('/posts', open)).expect(204);
    });

    it('writes as nobody it doesn’t know, nor as someone here', async () => {
      const { owner, slug } = await member();
      const me = await http()
        .get(`/api/v1/profiles/${owner.account.username}`)
        .set(owner.auth)
        .expect(200);
      for (const as of ['https://x.example/users/who', me.body.url as string])
        expect(
          (await write(slug, { content: 'Me?', as }).expect(403)).body
            .errorCode,
        ).toBe('CANNOT_POST_AS');
    });

    it('reacts to a comment with one emoji, and takes it back', async () => {
      const { closed } = await member();
      const { uri } = (
        await api('POST', '/posts/comments', {
          uri: closed,
          content: 'React',
        }).expect(201)
      ).body;
      const path = at('/comments/reaction', uri);
      await api('PUT', path, { emoji: '🔥' }).expect(200);
      const changed = await api('PUT', path, { emoji: '👍' }).expect(200);
      expect(changed.body.reactions).toEqual([
        { emoji: '👍', count: 1, mine: true, fromAskingServer: 1 },
      ]);
      expect((await api('DELETE', path).expect(200)).body.reactions).toEqual(
        [],
      );
      await api('PUT', path, { emoji: 'words' }).expect(400);
      const onPost = await api('PUT', at('/comments/reaction', closed), {
        emoji: '🔥',
      }).expect(400);
      expect(onPost.body.errorCode).toBe('REACTION_ONLY_ON_COMMENTS');
    });

    /** A picture on B, at a path of its own. */
    const picture = async (path: string) => {
      b.serveBytes(path, await geotaggedJpeg(300, 200));
      return `${b.origin}${path}`;
    };

    it('copies the pictures of a post and a comment here, in order', async () => {
      const { slug } = await member();
      const media = [
        { url: await picture('/p/1.jpg'), alt: 'One' },
        { url: await picture('/p/2.jpg'), alt: null },
      ];
      const made = await write(slug, { media }).expect(201);
      const copies = made.body.media as { url: string; alt: string | null }[];
      expect(copies.map((m) => m.alt)).toEqual(['One', null]);
      for (const { url } of copies)
        expect(url.startsWith(b.origin)).toBe(false);
      expect(made.body.sticker).toBeUndefined();
      const comment = await api('POST', '/posts/comments', {
        uri: made.body.uri,
        media: media.slice(0, 1),
      }).expect(201);
      expect(comment.body.media).toHaveLength(1);
    });

    it('copies a video of a post here, and refuses what is none', async () => {
      const { slug } = await member();
      b.serveBytes('/v/clip.mp4', await phoneVideo());
      const url = await picture('/v/poster.jpg');
      const made = await write(slug, {
        media: [{ url, alt: 'Clip', video: `${b.origin}/v/clip.mp4` }],
      }).expect(201);
      const [copy] = made.body.media as { alt: string; video: string }[];
      expect(copy.alt).toBe('Clip');
      expect(copy.video).toMatch(/\.mp4$/);
      expect(copy.video.startsWith(b.origin)).toBe(false);
      await write(slug, { media: [{ url, video: url }] }).expect(422);
    });

    it('posts nothing when one of the pictures can’t be had', async () => {
      const { slug } = await member();
      b.serve('/p/gone.jpg', 404);
      const before = uris(
        await api('GET', `/groups/${slug}/posts`).expect(200),
      );
      const res = await write(slug, {
        content: 'Two photos',
        media: [
          { url: await picture('/p/ok.jpg') },
          { url: `${b.origin}/p/gone.jpg` },
        ],
      }).expect(422);
      expect(res.body.errorCode).toBe('PICTURES_UNAVAILABLE');
      expect(
        uris(await api('GET', `/groups/${slug}/posts`).expect(200)),
      ).toEqual(before);
    });

    it('fetches no pictures for who is not in the group', async () => {
      const { slug } = await group();
      let asked = 0;
      b.serveWith('/p/bait.jpg', () => {
        asked++;
        return {};
      });
      const res = await write(slug, {
        media: [{ url: `${b.origin}/p/bait.jpg` }],
      }).expect(403);
      expect(res.body.errorCode).toBe('NOT_A_MEMBER');
      expect(asked).toBe(0);
    });

    it('sends a sticker of the group’s packs, and one of B as a picture that opens no pack', async () => {
      const { owner, slug } = await member();
      const upload = await http()
        .post('/api/v1/media')
        .set(owner.auth)
        .field('kind', 'sticker')
        .attach(
          'file',
          await sharp(await geotaggedJpeg(120, 120))
            .png()
            .toBuffer(),
          'one.png',
        )
        .expect(201);
      await http()
        .post(`/api/v1/groups/${slug}/sticker-packs`)
        .set(owner.auth)
        .send({ name: 'Cats', stickers: [{ mediaId: upload.body.id }] })
        .expect(201);
      const { packs } = (
        await api('GET', `/groups/${slug}/stickers`).expect(200)
      ).body as { packs: { name: string; stickers: { id: string }[] }[] };
      expect(packs.map((p) => p.name)).toEqual(['Cats']);
      const theirs = await write(slug, {
        sticker: { id: packs[0].stickers[0].id },
      }).expect(201);
      expect(theirs.body).toMatchObject({ sticker: true });
      expect(theirs.body.media).toHaveLength(1);

      b.serveBytes(
        '/p/sticker.webp',
        await sharp(await geotaggedJpeg(120, 120))
          .webp()
          .toBuffer(),
      );
      const own = await api('POST', '/posts/comments', {
        uri: theirs.body.uri,
        sticker: { url: `${b.origin}/p/sticker.webp`, alt: 'Meow' },
      }).expect(201);
      // A sticker comment has no words to change.
      expect(own.body).toMatchObject({
        sticker: true,
        permissions: { edit: false, delete: true },
      });
      const id = (theirs.body.uri as string).split('/').pop()!;
      const seen = await http()
        .get(`/api/v1/posts/${id}/comments`)
        .set(owner.auth)
        .expect(200);
      expect(seen.body.items[0]).toMatchObject({
        media: [],
        sticker: { packId: null, caption: 'Meow' },
      });
      // Another group's pack stays with its members.
      const other = await group();
      await api('GET', `/groups/${other.slug}/stickers`).expect(403);
    });

    it('posts a draft once, however often it is sent, and names it to its server alone', async () => {
      const { owner, slug, open } = await member();
      const draft = newId();
      const [one, two] = await Promise.all([
        write(slug, { content: 'Once', draft }).expect(201),
        write(slug, { content: 'Once', draft }).expect(201),
      ]);
      expect(two.body.uri).toBe(one.body.uri);
      expect(one.body.draft).toBe(draft);
      const wall = (await api('GET', `/groups/${slug}/posts`).expect(200)).body
        .items as { uri: string; draft?: string }[];
      expect(wall.filter((p) => p.draft === draft).map((p) => p.uri)).toEqual([
        one.body.uri,
      ]);
      expect(wall.find((p) => p.uri === open)!.draft).toBeUndefined();

      // As the group, the draft would tell who wrote it.
      await promote(slug, 'moderator');
      const asGroup = await write(slug, {
        content: 'We',
        as: await groupUri(slug),
        draft: newId(),
      }).expect(201);
      expect(asGroup.body.draft).toBeUndefined();

      const said = {
        uri: one.body.uri as string,
        content: 'Me too',
        draft: newId(),
      };
      const first = await api('POST', '/posts/comments', said).expect(201);
      const again = await api('POST', '/posts/comments', said).expect(201);
      expect(again.body.uri).toBe(first.body.uri);
      expect(again.body.draft).toBe(said.draft);

      // Deleted since, it does not come back.
      await http()
        .delete(`/api/v1/posts/${(one.body.uri as string).split('/').pop()!}`)
        .set(owner.auth)
        .expect(204);
      await write(slug, { content: 'Once', draft }).expect(404);
    });

    it('forgets drafts after a week', async () => {
      const { slug } = await member();
      const draft = newId();
      await write(slug, { content: 'Old', draft }).expect(201);
      const writes = t.app.get(RelayedWrites);
      await writes.cleanUp();
      t.clock.advance(8 * 24 * 60 * 60 * 1000);
      expect(await writes.cleanUp()).toBeGreaterThan(0);
    });

    it('makes, shows, changes and deletes a persona, and writes as it', async () => {
      const { slug } = await member();
      const card = await api('GET', `/groups/${slug}`).expect(200);
      expect(card.body).toMatchObject({
        personasAllowed: true,
        permissions: { post: true, writeAsGroup: false },
      });
      b.serveBytes('/p/avatar.jpg', await geotaggedJpeg(320, 240));
      const made = await api('POST', `/groups/${slug}/personas`, {
        name: 'Торвальд',
        avatar: { url: `${b.origin}/p/avatar.jpg`, alt: null },
      }).expect(201);
      const { uri } = made.body.actor as { uri: string };
      const name = uri.split('/').pop()!;
      expect(made.body).toMatchObject({
        actor: { type: 'persona', name: 'Торвальд' },
        group: { uri: await groupUri(slug), type: 'group' },
        writtenBy: { actor: { type: 'person' }, visibleTo: 'moderators' },
        ownerVisibleTo: 'moderators',
        permissions: { edit: true },
      });
      const avatar = made.body.avatar as { url: string };
      expect(avatar.url.startsWith(b.origin)).toBe(false);

      const whom = await api('GET', `/groups/${slug}/identities`).expect(200);
      expect(whom.body.group).toBe(false);
      expect(
        (whom.body.personas as { actor: { uri: string } }[]).map(
          (p) => p.actor.uri,
        ),
      ).toEqual([uri]);

      const post = await write(slug, { content: 'Ho!', as: uri }).expect(201);
      expect(post.body.author.uri).toBe(uri);

      // Left out, the picture stays; null takes it away.
      const renamed = await api('PATCH', `/personas/${name}`, {
        name: 'Елвіра',
      }).expect(200);
      expect(renamed.body).toMatchObject({ actor: { name: 'Елвіра' } });
      expect(renamed.body.avatar).not.toBeNull();
      const bare = await api('PATCH', `/personas/${name}`, {
        avatar: null,
      }).expect(200);
      expect(bare.body.avatar).toBeNull();

      await api('DELETE', `/personas/${name}`).expect(204);
      expect(
        (await api('GET', `/personas/${name}`).expect(200)).body,
      ).toMatchObject({ deleted: true, permissions: { edit: false } });
      await write(slug, { content: 'Ho!', as: uri }).expect(403);
    });

    it('lets nobody change a persona of someone here, or make one from outside', async () => {
      const { owner, slug } = await member();
      const theirs = await http()
        .post(`/api/v1/groups/${slug}/personas`)
        .set(owner.auth)
        .send({ name: 'Гліб' })
        .expect(201);
      const name = theirs.body.actor.username as string;
      const seen = await api('GET', `/personas/${name}`).expect(200);
      expect(seen.body.actor.name).toBe('Гліб');
      expect(seen.body.writtenBy).toBeNull();
      expect(seen.body.ownerVisibleTo).toBeNull();
      await api('PATCH', `/personas/${name}`, { name: 'Mine' }).expect(404);
      await api('DELETE', `/personas/${name}`).expect(404);

      const other = await group();
      const res = await api('POST', `/groups/${other.slug}/personas`, {
        name: 'Чужий',
      }).expect(403);
      expect(res.body.errorCode).toBe('NOT_A_MEMBER');
      await api('GET', `/groups/${other.slug}/identities`).expect(403);
    });
  });
});
