import { ConfigService } from '@nestjs/config';
import { Note } from '@fedify/vocab';
import { DataSource } from 'typeorm';
import type { MockInstance } from 'vitest';
import { ActorsService } from '../src/actors/actors.service.js';
import { newId } from '../src/common/ids.js';
import type { Env } from '../src/config/env.schema.js';
import { FederationDelivery } from '../src/federation/federation.delivery.js';
import { FederationService } from '../src/federation/federation.service.js';
import { InboxHandlers } from '../src/federation/inbox.handlers.js';
import { RemotePosts } from '../src/federation/remote-posts.js';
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

  const hideProfile = (person: Person) =>
    t
      .http()
      .patch('/api/v1/profiles/me/settings')
      .set(person.auth)
      .send({ profileVisibility: 'signed_in' })
      .expect(200);

  const post = async (by: Person, content: string, visibility = 'public') =>
    (
      await t
        .http()
        .post('/api/v1/walls/me/posts')
        .set(by.auth)
        .send({ content, visibility })
        .expect(201)
    ).body as { id: string; url: string };

  /** `server`'s actor following `person`, accepted, as a follower from before requests. */
  const storeFollower = async (person: Person, server: RemoteServer) => {
    const remote = await t.app.get(ActorsService).upsertRemote({
      type: 'person',
      uri: server.actorId,
      username: 'remote',
      domain: new URL(server.origin).host,
      inboxUrl: `${server.origin}/inbox`,
      sharedInboxUrl: `${server.origin}/inbox`,
      displayName: 'Remote Person',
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
