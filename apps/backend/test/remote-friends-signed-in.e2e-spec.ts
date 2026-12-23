import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { OutboxHandlerContext } from '@nestjs/outbox';
import { Note } from '@fedify/vocab';
import { DataSource } from 'typeorm';
import type { MockInstance } from 'vitest';
import { ActorsService } from '../src/actors/actors.service.js';
import { newId } from '../src/common/ids.js';
import type { Env } from '../src/config/env.schema.js';
import { FederatedPosts } from '../src/federation/federated-posts.service.js';
import { FederationDelivery } from '../src/federation/federation.delivery.js';
import { FederationService } from '../src/federation/federation.service.js';
import { InboxHandlers } from '../src/federation/inbox.handlers.js';
import { RemotePosts } from '../src/federation/remote-posts.js';
import { Post } from '../src/posts/post.entity.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  actorUri,
  befriendRemote,
  deliver,
  remoteActivity,
  signedGet,
  until,
} from './support/remote-friends.js';
import { type Received, RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';
const AP = 'application/activity+json';
/** Where Pleroma's EmojiReact is named. */
const LITEPUB = {
  EmojiReact: 'http://litepub.social/ns#EmojiReact',
};

/**
 * A person who shows their profile to people signed in here only, and
 * their friends on other servers: those count as signed in.
 */
describe('Friends on other servers of a person whose profile is for signed-in people only (e2e)', () => {
  let t: TestApp;
  /** The hidden person's friend. */
  let friend: RemoteServer;
  /** Follows the hidden person from before, and isn't their friend. */
  let follower: RemoteServer;
  let domain: string;
  let base: string;

  beforeAll(async () => {
    t = await createTestApp();
    [friend, follower] = await Promise.all([
      RemoteServer.start(),
      RemoteServer.start(),
    ]);
    const config = t.app.get<ConfigService<Env, true>>(ConfigService);
    domain = config.get('INSTANCE_DOMAIN', { infer: true });
    base = config.get('INSTANCE_URL', { infer: true });
  });

  afterAll(async () => {
    await t.app.close();
    await Promise.all([friend.stop(), follower.stop()]);
  });

  afterEach(() => vi.restoreAllMocks());

  const get = (path: string) =>
    t.http().get(path).set('Host', domain).set('Accept', AP);

  const pathOf = (url: string) => new URL(url).pathname;

  const hideProfile = (person: Person, profileVisibility = 'signed_in') =>
    t
      .http()
      .patch('/api/v1/profiles/me/settings')
      .set(person.auth)
      .send({ profileVisibility })
      .expect(200);
  const openProfile = (person: Person) => hideProfile(person, 'everyone');

  const post = async (by: Person, content: string, visibility = 'public') =>
    (
      await t
        .http()
        .post('/api/v1/walls/me/posts')
        .set(by.auth)
        .send({ content, visibility })
        .expect(201)
    ).body as { id: string; url: string };

  /**
   * `server`'s actor (or the other person there) following `person`,
   * accepted, as a follower from before requests.
   */
  const storeFollower = async (
    person: Person,
    server: RemoteServer,
    who: 'remote' | 'neighbour' = 'remote',
  ) => {
    const uri = who === 'remote' ? server.actorId : server.neighbourId;
    const remote = await t.app.get(ActorsService).upsertRemote({
      type: 'person',
      uri,
      username: who,
      domain: new URL(server.origin).host,
      inboxUrl: `${uri}/inbox`,
      sharedInboxUrl: `${server.origin}/inbox`,
      displayName: 'Remote Person',
      summary: null,
      iconUrl: null,
      imageUrl: null,
      publicKeyPem: null,
    });
    const [{ id: local }] = (await t.app
      .get(DataSource)
      .query(`SELECT id FROM actors WHERE uri = $1`, [
        actorUri(t, person),
      ])) as { id: string }[];
    await t.app.get(DataSource).query(
      `INSERT INTO follows (id, follower_actor_id, followed_actor_id, status, uri)
       VALUES ($1, $2, $3, 'accepted', $4)`,
      [newId(), remote.id, local, `${server.origin}/follows/${Math.random()}`],
    );
  };

  /** The `to` and `cc` of an activity or object as a remote inbox got it. */
  const addressing = (received: Record<string, unknown>) => ({
    to: [received.to ?? []].flat(),
    cc: [received.cc ?? []].flat(),
  });

  /**
   * What the app hands Fedify to send from now on, each call's
   * `[sender, recipients, activity, options]`.
   */
  const sendCalls = () => {
    const federation = t.app.get(FederationService);
    const context = federation.context.bind(federation);
    const sends: MockInstance[] = [];
    vi.spyOn(federation, 'context').mockImplementation(() => {
      const ctx = context();
      sends.push(vi.spyOn(ctx, 'sendActivity'));
      return ctx;
    });
    return () => sends.flatMap((send) => send.mock.calls as unknown[][]);
  };

  /** Resolves once the spied listener has run `times` times, and finished. */
  const handled = async (
    spy: { mock: { results: { value: unknown }[] } },
    times: number,
  ) => {
    await until(async () => spy.mock.results.length >= times);
    await Promise.all(
      spy.mock.results.slice(0, times).map((result) => result.value),
    );
  };

  describe('their posts', () => {
    let person: Person;
    let actor: string;
    let followers: string;

    beforeAll(async () => {
      person = await registerUser(t);
      await befriendRemote(t, person, friend);
      await storeFollower(person, follower);
      await hideProfile(person);
      actor = actorUri(t, person);
      followers = `${actor}/followers`;
    });

    const about = (type: string, url: string) =>
      friend.waitFor(
        (a) =>
          a.type === type &&
          a.actor === actor &&
          (a.object as Received | undefined)?.id === url,
      );

    it('go to their friends alone, a public one as for friends, and are served to them alone', async () => {
      const calls = sendCalls();
      const delivered = vi.spyOn(t.app.get(FederationDelivery), 'created');
      const edited = vi.spyOn(t.app.get(FederationDelivery), 'edited');
      const deleted = vi.spyOn(t.app.get(FederationDelivery), 'deleted');

      const written = await post(person, 'For whoever is signed in');
      const create = await about('Create', written.url);
      expect(addressing(create)).toEqual({ to: [followers], cc: [] });
      expect(addressing(create.object as Received)).toEqual({
        to: [followers],
        cc: [],
      });
      await handled(delivered, 1);

      // Served to the friend, signed; to nobody else, the follower neither.
      const path = pathOf(written.url);
      await get(path).expect(404);
      expect((await signedGet(t, follower, path)).status).toBe(404);
      const fetched = await signedGet(t, friend, path);
      expect(fetched.status).toBe(200);
      const note = await Note.fromJsonLd(fetched.body);
      expect(note.toIds.map(String)).toEqual([followers]);
      expect(note.toIds.map(String)).not.toContain(PUBLIC);
      // Still nobody finds them: no outbox.
      await get(`/users/${person.account.username}/outbox`).expect(404);

      await t
        .http()
        .patch(`/api/v1/posts/${written.id}`)
        .set(person.auth)
        .send({ content: 'Edited' })
        .expect(200);
      const update = await about('Update', written.url);
      expect(addressing(update)).toEqual({ to: [followers], cc: [] });
      await handled(edited, 1);

      // A deletion goes to whoever may have had it, the follower too.
      await t
        .http()
        .delete(`/api/v1/posts/${written.id}`)
        .set(person.auth)
        .expect(204);
      await about('Delete', written.url);
      await handled(deleted, 1);

      const sent = calls().filter(([, , activity]) =>
        (activity as { id: URL }).id.href.startsWith(written.url),
      );
      const recipients = sent.map(([, to]) =>
        (to as { id: URL }[]).map((r) => r.id.href).sort(),
      );
      expect(recipients).toEqual([
        [friend.actorId],
        [friend.actorId],
        [friend.actorId, follower.actorId].sort(),
      ]);
      // Each to its recipient's own inbox, while it is for friends.
      expect(sent[0][3]).toMatchObject({ preferSharedInbox: false });
      expect(sent[1][3]).toMatchObject({ preferSharedInbox: false });
    });

    it('take likes, comments and reactions from their friends alone', async () => {
      const written = await post(person, 'Say something');
      await about('Create', written.url);
      const view = async () =>
        (
          await t
            .http()
            .get(`/api/v1/posts/${written.id}`)
            .set(person.auth)
            .expect(200)
        ).body as { likes: { count: number }; comments: number };
      const send = async (from: RemoteServer, type: string, object: unknown) =>
        expect(
          await deliver(t, from, '/inbox', remoteActivity(from, type, object)),
        ).toBe(202);
      const liked = vi.spyOn(t.app.get(InboxHandlers), 'like');
      const created = vi.spyOn(t.app.get(RemotePosts), 'created');
      const reacted = vi.spyOn(t.app.get(InboxHandlers), 'emojiReact');

      await send(follower, 'Like', written.url);
      await handled(liked, 1);
      expect((await view()).likes.count).toBe(0);
      await send(friend, 'Like', written.url);
      await handled(liked, 2);
      expect((await view()).likes.count).toBe(1);

      // As the other server addresses what is said under a post for
      // friends: to the author's followers, who are their friends.
      const reply = (from: RemoteServer, n: number) => ({
        id: `${from.origin}/notes/reply-${n}`,
        type: 'Note',
        attributedTo: from.actorId,
        inReplyTo: written.url,
        to: [followers],
        content: `<p>Reply ${n}</p>`,
        published: '2026-12-01T10:00:00Z',
      });
      await send(follower, 'Create', reply(follower, 1));
      await handled(created, 1);
      expect((await view()).comments).toBe(0);
      await send(friend, 'Create', reply(friend, 2));
      await handled(created, 2);
      expect((await view()).comments).toBe(1);

      const said = (
        await t
          .http()
          .post(`/api/v1/posts/${written.id}/comments`)
          .set(person.auth)
          .send({ content: 'Thanks' })
          .expect(201)
      ).body as { id: string };
      const saidUrl = `${base}/posts/${said.id}`;
      const reactions = async () =>
        (
          await t
            .http()
            .get(`/api/v1/posts/${said.id}/reactions`)
            .set(person.auth)
            .expect(200)
        ).body.items as unknown[];
      const react = async (from: RemoteServer) =>
        expect(
          await deliver(t, from, '/inbox', {
            ...remoteActivity(from, 'EmojiReact', saidUrl),
            '@context': ['https://www.w3.org/ns/activitystreams', LITEPUB],
            content: '🔥',
          }),
        ).toBe(202);
      await react(follower);
      await handled(reacted, 1);
      expect(await reactions()).toHaveLength(0);
      await react(friend);
      await handled(reacted, 2);
      expect(await reactions()).toHaveLength(1);
    });

    it('go to their friends with what anyone here says under them', async () => {
      const calls = sendCalls();
      const commented = vi.spyOn(t.app.get(FederationDelivery), 'commented');
      const open = await registerUser(t);
      const hidden = await registerUser(t);
      await hideProfile(hidden);
      const written = await post(person, 'Talk to me');
      await about('Create', written.url);

      for (const [n, by] of [person, open, hidden].entries()) {
        const said = (
          await t
            .http()
            .post(`/api/v1/posts/${written.id}/comments`)
            .set(by.auth)
            .send({ content: `Comment ${n}` })
            .expect(201)
        ).body as { id: string };
        const url = `${base}/posts/${said.id}`;
        const create = await friend.waitFor(
          (a) =>
            a.type === 'Create' &&
            a.actor === actorUri(t, by) &&
            (a.object as Received | undefined)?.id === url,
        );
        // To the post's author too, when it is someone else's.
        expect(addressing(create)).toEqual({
          to: by === person ? [followers] : [followers, actor],
          cc: [],
        });
        await handled(commented, n + 1);
        const [[, to, , options]] = calls().filter(([, , activity]) =>
          (activity as { id: URL }).id.href.startsWith(url),
        );
        expect((to as { id: URL }[]).map((r) => r.id.href)).toEqual([
          friend.actorId,
        ]);
        expect(options).toMatchObject({ preferSharedInbox: false });
      }
    });

    it('for friends go to their friends alone', async () => {
      const calls = sendCalls();
      const delivered = vi.spyOn(t.app.get(FederationDelivery), 'created');
      const written = await post(person, 'For friends', 'followers');
      const create = await about('Create', written.url);
      expect(addressing(create)).toEqual({ to: [followers], cc: [] });
      await handled(delivered, 1);
      const [[, to]] = calls().filter(([, , activity]) =>
        (activity as { id: URL }).id.href.startsWith(written.url),
      );
      expect((to as { id: URL }[]).map((r) => r.id.href)).toEqual([
        friend.actorId,
      ]);
    });
  });

  describe('what other servers already have', () => {
    /** A new person, a friend of `friend`'s person, who writes a public post. */
    const setUp = async () => {
      const person = await registerUser(t);
      await befriendRemote(t, person, friend);
      const actor = actorUri(t, person);
      return { person, actor, followers: `${actor}/followers` };
    };
    const outboxContext = (key: string) =>
      ({
        message: { id: randomUUID(), key },
        signal: new AbortController().signal,
      }) as OutboxHandlerContext;
    const by = (server: RemoteServer, type: string, url: string) =>
      server.waitFor(
        (a) =>
          a.type === type &&
          ((a.object as Received | undefined)?.id ?? a.object) === url,
      );

    it('takes their friends’ replies to a post sent while they hid their profile, once they open it', async () => {
      const { person, followers } = await setUp();
      await hideProfile(person);
      const written = await post(person, 'Sent while hidden');
      await by(friend, 'Create', written.url);
      const created = vi.spyOn(t.app.get(RemotePosts), 'created');
      const updated = vi.spyOn(t.app.get(RemotePosts), 'updated');
      // As their server addresses what is said under a post for friends.
      const reply = (n: number, content = `Reply ${n}`) => ({
        id: `${friend.origin}/notes/kept-${written.id}-${n}`,
        type: 'Note',
        attributedTo: friend.actorId,
        inReplyTo: written.url,
        to: [followers],
        content: `<p>${content}</p>`,
        published: '2026-12-01T10:00:00Z',
      });
      const send = async (type: string, object: unknown) =>
        expect(
          await deliver(
            t,
            friend,
            '/inbox',
            remoteActivity(friend, type, object),
          ),
        ).toBe(202);
      const comments = async () =>
        (
          (await t.app
            .get(DataSource)
            .query(
              `SELECT content_html FROM posts WHERE reply_to_post_id = $1 AND deleted_at IS NULL`,
              [written.id],
            )) as { content_html: string }[]
        )
          .map((row) => row.content_html)
          .sort();

      await send('Create', reply(1));
      await handled(created, 1);
      await openProfile(person);

      // Their copy is still for friends, and so is what is said under it.
      await send('Create', reply(2));
      await handled(created, 2);
      await send('Update', {
        ...reply(1, 'Reply 1, edited'),
        updated: '2026-12-01T11:00:00Z',
      });
      await handled(updated, 1);
      expect(await comments()).toEqual([
        '<p>Reply 1, edited</p>',
        '<p>Reply 2</p>',
      ]);
    });

    it('withdraws a comment from whoever had it, once its author hid their profile', async () => {
      const { person } = await setUp();
      await storeFollower(person, follower);
      const written = await post(person, 'Open to everyone');
      await by(follower, 'Create', written.url);
      const said = (
        await t
          .http()
          .post(`/api/v1/posts/${written.id}/comments`)
          .set(person.auth)
          .send({ content: 'Said in the open' })
          .expect(201)
      ).body as { id: string };
      const url = `${base}/posts/${said.id}`;
      await by(follower, 'Create', url);

      await hideProfile(person);
      await t
        .http()
        .delete(`/api/v1/posts/${said.id}`)
        .set(person.auth)
        .expect(204);
      await by(follower, 'Delete', url);
    });

    it('takes a sticker down without deleting the post on a server where a friend has it', async () => {
      const { person } = await setUp();
      // Someone on the friend's server who only follows them, and someone
      // on a server with no friend of theirs.
      await storeFollower(person, friend, 'neighbour');
      await storeFollower(person, follower);
      const written = await post(person, 'With a sticker, once');
      await by(follower, 'Create', written.url);
      await hideProfile(person);

      const calls = sendCalls();
      await t.app
        .get(FederationDelivery)
        .edited(
          { postId: written.id, stickerRemoved: true },
          outboxContext(`post:${written.id}`),
        );
      const sent = calls()
        .filter(([, , activity]) =>
          (activity as { id: URL }).id.href.startsWith(written.url),
        )
        .map(([, to, activity]) => [
          (activity as { constructor: { name: string } }).constructor.name,
          (to as { id: URL }[]).map((r) => r.id.href).sort(),
        ]);
      expect(sent).toEqual([
        ['Update', [friend.actorId]],
        ['Delete', [follower.actorId]],
      ]);
    });

    it('addresses a post by whether its author hid their profile when its delivery read it', async () => {
      const { person, followers } = await setUp();
      const written = await post(person, 'Read once');
      const row = await t.app
        .get(DataSource)
        .getRepository(Post)
        .findOneByOrFail({ id: written.id });
      const ctx = t.app.get(FederationService).context();
      const posts = t.app.get(FederatedPosts);
      const [asOpen] = await posts.notes(ctx, [row]);
      expect(asOpen.toIds.map(String)).toContain(PUBLIC);
      const [asHidden] = await posts.notes(ctx, [row], {
        hidden: new Set([row.authorActorId]),
      });
      expect(asHidden.toIds.map(String)).toEqual([followers]);
    });
  });

  describe('what they do under the posts of others on other servers', () => {
    let person: Person;
    let actor: string;
    /** Someone else's friend, not the hidden person's. */
    let other: RemoteServer;
    let notes = 0;

    beforeAll(async () => {
      other = await RemoteServer.start();
      person = await registerUser(t);
      await befriendRemote(t, person, friend);
      await befriendRemote(t, await registerUser(t), other);
      await hideProfile(person);
      actor = actorUri(t, person);
    });

    afterAll(() => other.stop());

    /** A public Note by `from`'s actor, sent here and stored: its id here. */
    const storedNote = async (from: RemoteServer, inReplyTo?: string) => {
      notes += 1;
      const uri = `${from.origin}/notes/${notes}`;
      const created = vi.spyOn(t.app.get(RemotePosts), 'created');
      expect(
        await deliver(
          t,
          from,
          '/inbox',
          remoteActivity(from, 'Create', {
            id: uri,
            type: 'Note',
            attributedTo: from.actorId,
            to: [PUBLIC],
            cc: [from.followersId],
            ...(inReplyTo ? { inReplyTo } : {}),
            content: `<p>Note ${notes}</p>`,
            published: '2026-12-01T10:00:00Z',
          }),
        ),
      ).toBe(202);
      await handled(created, 1);
      created.mockRestore();
      const [{ id }] = (await t.app
        .get(DataSource)
        .query(`SELECT id FROM posts WHERE uri = $1`, [uri])) as {
        id: string;
      }[];
      return { id, uri };
    };

    const act = async (postId: string, commentId: string) => {
      await t
        .http()
        .post(`/api/v1/posts/${postId}/comments`)
        .set(person.auth)
        .send({ content: 'Nice' })
        .expect(201);
      await t
        .http()
        .put(`/api/v1/posts/${postId}/like`)
        .set(person.auth)
        .expect(200);
      await t
        .http()
        .put(`/api/v1/posts/${commentId}/reaction`)
        .set(person.auth)
        .send({ emoji: '👍' })
        .expect(200);
    };

    it('reach a friend’s server', async () => {
      const theirs = await storedNote(friend);
      const reply = await storedNote(friend, theirs.uri);
      await act(theirs.id, reply.id);
      const by = (type: string, object: (o: unknown) => boolean) =>
        friend.waitFor(
          (a) => a.type === type && a.actor === actor && object(a.object),
        );
      await by(
        'Create',
        (o) => (o as Received | undefined)?.inReplyTo === theirs.uri,
      );
      await by('Like', (o) => o === theirs.uri);
      await by('EmojiReact', (o) => o === reply.uri);
    });

    it('stay here under the comment of someone on another server than their friend', async () => {
      const calls = sendCalls();
      const theirs = await storedNote(friend);
      const reply = await storedNote(other, theirs.uri);
      await t
        .http()
        .put(`/api/v1/posts/${reply.id}/like`)
        .set(person.auth)
        .expect(200);
      await t
        .http()
        .put(`/api/v1/posts/${reply.id}/reaction`)
        .set(person.auth)
        .send({ emoji: '👍' })
        .expect(200);
      const later = await storedNote(friend);
      await t
        .http()
        .put(`/api/v1/posts/${later.id}/like`)
        .set(person.auth)
        .expect(200);
      await friend.waitFor((a) => a.type === 'Like' && a.object === later.uri);
      expect(
        calls().filter(([, to]) =>
          (to as { id: URL }[]).some((r) => r.id.href === other.actorId),
        ),
      ).toEqual([]);
      expect(other.received.filter((a) => a.actor === actor)).toEqual([]);
    });

    it('stay here under the post of someone who isn’t their friend', async () => {
      const calls = sendCalls();
      const theirs = await storedNote(other);
      const reply = await storedNote(other, theirs.uri);
      const commented = vi.spyOn(t.app.get(FederationDelivery), 'commented');
      await act(theirs.id, reply.id);
      await handled(commented, 1);
      // What goes out goes in order, so a later activity tells the earlier
      // ones have been handed on, or dropped.
      const later = await storedNote(friend);
      await t
        .http()
        .put(`/api/v1/posts/${later.id}/like`)
        .set(person.auth)
        .expect(200);
      await friend.waitFor((a) => a.type === 'Like' && a.object === later.uri);
      expect(
        calls().filter(([, to]) =>
          (to as { id: URL }[]).some((r) => r.id.href === other.actorId),
        ),
      ).toEqual([]);
      expect(other.received.filter((a) => a.actor === actor)).toEqual([]);
    });
  });
});
