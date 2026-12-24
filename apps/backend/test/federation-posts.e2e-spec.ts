import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { FetchError } from '@fedify/fedify';
import { Like, Note } from '@fedify/vocab';
import { DataSource } from 'typeorm';
import type { MockInstance } from 'vitest';
import { GroupMember } from '../src/groups/group-member.entity.js';
import { newId } from '../src/common/ids.js';
import { ActorsService } from '../src/actors/actors.service.js';
import { ActivityLog } from '../src/common/activity-log.js';
import type { Env } from '../src/config/env.schema.js';
import { FederatedPosts } from '../src/federation/federated-posts.service.js';
import { FederationService } from '../src/federation/federation.service.js';
import { InboxHandlers } from '../src/federation/inbox.handlers.js';
import { LikeFederation } from '../src/federation/like-federation.js';
import { RemoteFriendships } from '../src/federation/remote-friendships.js';
import { RemotePosts } from '../src/federation/remote-posts.js';
import { FollowsService } from '../src/follows/follows.service.js';
import { MediaService } from '../src/media/media.service.js';
import { MAX_COMMENT_LENGTH } from '../src/posts/post-options.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  actorUri,
  befriendRemote,
  deliver,
  remoteActivity,
  remoteHandle,
  settled,
  signedGet,
  until,
} from './support/remote-friends.js';
import { type Received, RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';

interface FeedItem {
  id: string;
  url: string;
  author: { handle: string };
  wall: { handle: string };
  content: string;
  text: string;
  visibility: string;
  createdAt: string;
  editedAt: string | null;
  share: { post: { id: string } | null } | null;
  permissions: Record<string, boolean>;
}

describe('Posts from other servers (e2e)', () => {
  let t: TestApp;
  /** Olena's friend. */
  let remote: RemoteServer;
  /** Taras's friend, not Olena's. */
  let other: RemoteServer;
  /** Nobody's: nobody here follows its actor. */
  let stranger: RemoteServer;
  let olena: Person;
  let taras: Person;

  beforeAll(async () => {
    t = await createTestApp();
    [remote, other, stranger] = await Promise.all([
      RemoteServer.start(),
      RemoteServer.start(),
      RemoteServer.start(),
    ]);
    olena = await registerUser(t);
    taras = await registerUser(t);
    await befriendRemote(t, olena, remote);
    await befriendRemote(t, taras, other);
  });

  afterAll(async () => {
    await t.app.close();
    await Promise.all([remote.stop(), other.stop(), stranger.stop()]);
  });

  afterEach(() => vi.restoreAllMocks());

  let notes = 0;
  /** A public Note by `from`'s actor, with `fields` over the usual ones. */
  const noteBy = (from: RemoteServer, fields: Record<string, unknown> = {}) => {
    notes += 1;
    return {
      id: `${from.origin}/notes/${notes}`,
      type: 'Note',
      attributedTo: from.actorId,
      to: [PUBLIC],
      cc: [from.followersId],
      content: `<p>Note ${notes}</p>`,
      published: '2026-12-01T10:00:00Z',
      ...fields,
    };
  };

  /** `type` of `object` by `from`'s actor, POSTed to the shared inbox. */
  const send = async (from: RemoteServer, type: string, object: unknown) =>
    expect(
      await deliver(t, from, '/inbox', remoteActivity(from, type, object)),
    ).toBe(202);

  /** Spies on a RemotePosts listener, to wait until it has run. */
  const watch = (listener: 'created' | 'updated' | 'deleted') =>
    vi.spyOn(t.app.get(RemotePosts), listener);

  /** Waits until the listener has run `times` times, and finished. */
  const handled = async (
    spy: { mock: { results: { value: unknown }[] } },
    times: number,
  ) => {
    await until(async () => spy.mock.results.length >= times);
    await Promise.all(
      spy.mock.results.slice(0, times).map((result) => result.value),
    );
  };

  const feed = async (of: Person) =>
    (await t.http().get('/api/v1/feed').set(of.auth).expect(200)).body
      .items as FeedItem[];

  /** The feed item of the post the Note `uri` became, if it is there. */
  const inFeed = async (of: Person, uri: string) =>
    (await feed(of)).find((item) => item.url === uri);

  /** A public Note of Olena's friend, once stored here, and its post's id. */
  const storedNote = async () => {
    const created = watch('created');
    const note = noteBy(remote);
    await send(remote, 'Create', note);
    await handled(created, 1);
    created.mockRestore();
    return { note, id: (await inFeed(olena, note.id))!.id };
  };

  /** The words of the post or comment `uri` names, as stored. */
  const storedText = async (uri: string) => {
    const [row] = await t.app
      .get(DataSource)
      .query<{ text: string }[]>(
        'SELECT content_source AS text FROM posts WHERE uri = $1',
        [uri],
      );
    return row?.text;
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

  /** Whether the post or comment with this uri or id is deleted (if stored). */
  const deletedHere = async (uriOrId: string) => {
    const [row] = await t.app.get(DataSource).query<{ deleted: boolean }[]>(
      `SELECT deleted_at IS NOT NULL AS deleted FROM posts
          WHERE uri = $1 OR id::text = $1`,
      [uriOrId],
    );
    return row?.deleted;
  };

  const storedCount = async (uri: string) => {
    const [{ count }] = await t.app
      .get(DataSource)
      .query<{ count: number }[]>(
        'SELECT count(*)::int AS count FROM posts WHERE uri = $1',
        [uri],
      );
    return count;
  };

  /** Whom the post or comment with this id is for, as stored. */
  const visibilityOf = async (id: string) => {
    const [row] = await t.app
      .get(DataSource)
      .query<{ visibility: string }[]>(
        'SELECT visibility FROM posts WHERE id = $1',
        [id],
      );
    return row?.visibility;
  };

  /**
   * A point the app's code stops at (`stop()`, from a spy) until the test
   * lets it go on (`go()`); `stopped` settles once it is there.
   */
  const gate = () => {
    let arrived!: () => void;
    let go!: () => void;
    const stopped = new Promise<void>((resolve) => (arrived = resolve));
    const released = new Promise<void>((resolve) => (go = resolve));
    return {
      stopped,
      go,
      stop: async () => {
        arrived();
        await released;
      },
    };
  };

  it('takes a public post of a friend, as plain text, for every signed-in reader', async () => {
    const created = watch('created');
    const note = noteBy(remote, {
      content:
        '<p>Hi <b>there</b><script>alert(1)</script> https://example.org/x</p>',
    });
    await send(remote, 'Create', note);
    await handled(created, 1);

    const item = await inFeed(olena, note.id);
    expect(item).toMatchObject({
      author: { handle: remoteHandle(remote) },
      wall: { handle: remoteHandle(remote) },
      text: 'Hi there https://example.org/x',
      visibility: 'public',
      createdAt: '2026-12-01T10:00:00.000Z',
      editedAt: null,
      // Nobody here edits it, deletes it or writes on its wall.
      permissions: { edit: false, delete: false, comment: true, share: true },
    });
    expect(item!.content).not.toMatch(/<script|<b>/);
    expect(item!.content).toContain('<a href="https://example.org/x"');

    await t.http().get(`/api/v1/posts/${item!.id}`).set(olena.auth).expect(200);
    const liked = await t
      .http()
      .put(`/api/v1/posts/${item!.id}/like`)
      .set(olena.auth)
      .expect(200);
    expect(liked.body).toEqual({ count: 1, liked: true });
    // Shared, it shows under the share, as any public post.
    const share = await t
      .http()
      .post(`/api/v1/posts/${item!.id}/shares`)
      .set(olena.auth)
      .send({ content: 'Look' })
      .expect(201);
    expect(share.body.share.post).toMatchObject({
      id: item!.id,
      author: { handle: remoteHandle(remote) },
    });

    // Not Taras's friend: not in his feed, though he may read it, being
    // signed in here. Nobody signed out may.
    expect(await inFeed(taras, note.id)).toBeUndefined();
    await t.http().get(`/api/v1/posts/${item!.id}`).set(taras.auth).expect(200);
    await t.http().get(`/api/v1/posts/${item!.id}`).expect(404);
  });

  it('takes a friend’s post for friends, for their friends here alone, and no direct message', async () => {
    const created = watch('created');
    const forFriends = noteBy(remote, { to: [remote.followersId], cc: [] });
    await send(remote, 'Create', forFriends);
    await handled(created, 1);
    const direct = noteBy(remote, { to: [actorUri(t, olena)], cc: [] });
    await send(remote, 'Create', direct);
    await handled(created, 2);

    expect(await storedCount(direct.id)).toBe(0);
    const item = await inFeed(olena, forFriends.id);
    expect(item).toMatchObject({
      author: { handle: remoteHandle(remote) },
      wall: { handle: remoteHandle(remote) },
      visibility: 'followers',
    });
    // Taras isn't the remote's friend: neither in his feed nor for him.
    expect(await inFeed(taras, forFriends.id)).toBeUndefined();
    await t.http().get(`/api/v1/posts/${item!.id}`).set(taras.auth).expect(404);
    await t.http().get(`/api/v1/posts/${item!.id}`).expect(404);
  });

  it('takes no post for friends from someone only followed here', async () => {
    const followed = await RemoteServer.start();
    try {
      // Taras asks; it accepts, but doesn't ask back.
      const tarass = actorUri(t, taras);
      await t
        .http()
        .post('/api/v1/friends/requests')
        .set(taras.auth)
        .send({ address: remoteHandle(followed) })
        .expect(200);
      const follow = await followed.waitFor(
        (activity) => activity.type === 'Follow' && activity.actor === tarass,
      );
      expect(
        await deliver(
          t,
          followed,
          `/users/${taras.account.username}/inbox`,
          remoteActivity(followed, 'Accept', {
            id: follow.id,
            type: 'Follow',
            actor: tarass,
            object: followed.actorId,
          }),
        ),
      ).toBe(202);
      await until(async () => {
        const [row] = await t.app.get(DataSource).query<{ status: string }[]>(
          `SELECT f.status FROM follows f
             JOIN actors a ON a.id = f.followed_actor_id
            WHERE a.uri = $1`,
          [followed.actorId],
        );
        return row?.status === 'accepted';
      });

      const created = watch('created');
      const forFriends = noteBy(followed, {
        to: [followed.followersId],
        cc: [],
      });
      const open = noteBy(followed);
      await send(followed, 'Create', forFriends);
      await send(followed, 'Create', open);
      await handled(created, 2);
      expect(await storedCount(forFriends.id)).toBe(0);
      expect(await storedCount(open.id)).toBe(1);
    } finally {
      await followed.stop();
    }
  });

  it('takes no post that isn’t its sender’s, nor of someone nobody here follows', async () => {
    const created = watch('created');
    const strangers = noteBy(stranger);
    await send(stranger, 'Create', strangers);
    await handled(created, 1);

    // A Note on another server: not even fetched from there.
    const elsewhere = noteBy(stranger, { attributedTo: remote.actorId });
    await send(remote, 'Create', elsewhere);
    await handled(created, 2);

    const someoneElses = noteBy(remote, { attributedTo: other.actorId });
    await send(remote, 'Create', someoneElses);
    await handled(created, 3);

    const reply = noteBy(remote, { inReplyTo: `${remote.origin}/notes/0` });
    await send(remote, 'Create', reply);
    await handled(created, 4);

    for (const { id } of [strangers, elsewhere, someoneElses, reply]) {
      expect(await storedCount(id)).toBe(0);
    }
  });

  it('stores a post once, however often it comes, and never dated later than now', async () => {
    const created = watch('created');
    const note = noteBy(remote, { published: '2999-01-01T00:00:00Z' });
    await send(remote, 'Create', note);
    await send(remote, 'Create', note);
    await handled(created, 2);

    expect(await storedCount(note.id)).toBe(1);
    const item = await inFeed(olena, note.id);
    expect(Date.parse(item!.createdAt)).toBeLessThanOrEqual(Date.now());
  });

  it('fetches a Note its Create names by id only', async () => {
    const created = watch('created');
    const note = noteBy(remote, { content: '<p>Fetched</p>' });
    remote.serve(new URL(note.id).pathname, {
      '@context': 'https://www.w3.org/ns/activitystreams',
      ...note,
    });
    await send(remote, 'Create', note.id);
    await handled(created, 1);

    expect((await inFeed(olena, note.id))?.text).toBe('Fetched');
  });

  it('links to the original of a post with only pictures', async () => {
    const created = watch('created');
    const original = `${remote.origin}/@remote/7`;
    const note = noteBy(remote, {
      content: undefined,
      url: original,
      attachment: [
        {
          type: 'Document',
          mediaType: 'image/jpeg',
          url: 'https://files.example/a.jpg',
        },
      ],
    });
    await send(remote, 'Create', note);
    await handled(created, 1);

    const item = await inFeed(olena, note.id);
    expect(item?.text).toBe(original);
    expect(item?.content).toContain(`<a href="${original}"`);
  });

  it('quotes a friend’s post in a share of it, for other servers too, until it is deleted', async () => {
    const { note, id } = await storedNote();
    const config: ConfigService<Env, true> = t.app.get(ConfigService);
    const noteOf = async (postId: string) =>
      Note.fromJsonLd(
        (
          await t
            .http()
            .get(`/posts/${postId}`)
            .set('Host', config.get('INSTANCE_DOMAIN', { infer: true }))
            .set('Accept', 'application/activity+json')
            .expect(200)
        ).body,
      );
    // Without words of its own: the quote is all it says.
    const share = (
      await t
        .http()
        .post(`/api/v1/posts/${id}/shares`)
        .set(olena.auth)
        .send({})
        .expect(201)
    ).body as { id: string };
    const quoteLine = `<p class="quote-inline">RE: <a href="${note.id}">${note.id}</a></p>`;

    const quote = await noteOf(share.id);
    expect(quote.quoteUrl?.href).toBe(note.id);
    expect(quote.content?.toString()).toBe(quoteLine);
    // So it reaches her friends' servers, the post's own among them.
    const shareUri = `${config.get('INSTANCE_URL', { infer: true })}/posts/${share.id}`;
    const created = await remote.waitFor(
      (activity) =>
        activity.type === 'Create' &&
        (activity.object as Received | undefined)?.id === shareUri,
    );
    expect(created).toMatchObject({ object: { content: quoteLine } });

    // Deleted on its own server, it is quoted no more.
    const deleted = watch('deleted');
    await send(remote, 'Delete', { id: note.id, type: 'Tombstone' });
    await handled(deleted, 1);
    const unquoted = await noteOf(share.id);
    expect(unquoted.quoteUrl).toBeNull();
    expect(unquoted.content?.toString()).not.toContain(note.id);
  });

  describe('quotes of posts here', () => {
    /** The terms servers name quotes with, beside ActivityStreams'. */
    const QUOTE_CONTEXT = [
      'https://www.w3.org/ns/activitystreams',
      {
        quote: { '@id': 'https://w3id.org/fep/044f#quote', '@type': '@id' },
        quoteUrl: 'as:quoteUrl',
        _misskey_quote: 'https://misskey-hub.net/ns#_misskey_quote',
      },
    ];

    /** `type` of `note` by the friend's actor, with those terms. */
    const sendQuoting = async (type: string, note: object) =>
      expect(
        await deliver(t, remote, '/inbox', {
          ...remoteActivity(remote, type, note),
          '@context': QUOTE_CONTEXT,
        }),
      ).toBe(202);

    /** The line servers add for those that show no quotes. */
    const reLine = (url: string) =>
      `<p class="quote-inline">RE: <a href="${url}">${url}</a></p>`;

    const write = async (by: Person, content: string, visibility = 'public') =>
      (
        await t
          .http()
          .post('/api/v1/walls/me/posts')
          .set(by.auth)
          .send({ content, visibility })
          .expect(201)
      ).body as { id: string; url: string };

    it('takes a friend’s quote of a post here as a share of it, with words or without, and tells its author', async () => {
      const own = await write(olena, 'Share me');
      const created = watch('created');
      // As Pletyvo sends a share: quoteUrl (and its aliases), and the line.
      const worded = noteBy(remote, {
        quoteUrl: own.url,
        _misskey_quote: own.url,
        content: `<p>My words</p>${reLine(own.url)}`,
      });
      // As Mastodon sends a quote: FEP-044f's quote.
      const wordless = noteBy(remote, {
        quote: own.url,
        content: reLine(own.url),
      });
      await sendQuoting('Create', worded);
      await sendQuoting('Create', wordless);
      await handled(created, 2);

      expect(await inFeed(olena, worded.id)).toMatchObject({
        author: { handle: remoteHandle(remote) },
        text: 'My words',
        content: '<p>My words</p>',
        share: { post: { id: own.id } },
      });
      expect(await inFeed(olena, wordless.id)).toMatchObject({
        text: '',
        content: '',
        share: { post: { id: own.id } },
      });

      // Her post's author is told of each, as of a share made here: in one
      // line, as shares of one post are.
      const told = async () => {
        const [{ count }] = await t.app
          .get(DataSource)
          .query<{ count: number }[]>(
            `SELECT count(*)::int AS count FROM notifications
              WHERE type = 'repost' AND post_id = $1`,
            [own.id],
          );
        return count;
      };
      await until(async () => (await told()) === 2);
      const { items } = (
        await t.http().get('/api/v1/notifications').set(olena.auth).expect(200)
      ).body as {
        items: {
          type: string;
          actors: { handle: string }[];
          post: { id: string } | null;
        }[];
      };
      expect(items.filter((n) => n.post?.id === own.id)).toMatchObject([
        { type: 'repost', actors: [{ handle: remoteHandle(remote) }] },
      ]);

      // Its edit changes its words, and it stays a share.
      const updated = watch('updated');
      await sendQuoting('Update', {
        ...worded,
        content: `<p>Better words</p>${reLine(own.url)}`,
      });
      await handled(updated, 1);
      expect(await inFeed(olena, worded.id)).toMatchObject({
        text: 'Better words',
        share: { post: { id: own.id } },
      });

      // A quote of a share here shares what that shares, as a share of it
      // made here does.
      const reshare = (
        await t
          .http()
          .post(`/api/v1/posts/${own.id}/shares`)
          .set(taras.auth)
          .send({ content: 'Seen this?' })
          .expect(201)
      ).body as { url: string };
      const ofShare = noteBy(remote, {
        quoteUrl: reshare.url,
        content: reLine(reshare.url),
      });
      await sendQuoting('Create', ofShare);
      await handled(created, 3);
      expect(await inFeed(olena, ofShare.id)).toMatchObject({
        text: '',
        share: { post: { id: own.id } },
      });
    });

    describe('of posts elsewhere', () => {
      /** Olena's friend too, on a Pletyvo server. */
      let pletyvo: RemoteServer;
      beforeAll(async () => {
        pletyvo = await RemoteServer.start();
        pletyvo.speaksPletyvo();
        await befriendRemote(t, olena, pletyvo);
      });
      afterAll(async () => {
        await t
          .http()
          .delete(
            `/api/v1/friends/${encodeURIComponent(remoteHandle(pletyvo))}`,
          )
          .set(olena.auth)
          .expect(204);
        await pletyvo.stop();
      });

      const sendShare = async (type: string, note: object, from = pletyvo) =>
        expect(
          await deliver(t, from, '/inbox', {
            ...remoteActivity(from, type, note),
            '@context': QUOTE_CONTEXT,
          }),
        ).toBe(202);
      const shareNote = (uri: string, words = 'Look') =>
        noteBy(pletyvo, {
          quoteUrl: uri,
          content: `<p>${words}</p>${reLine(uri)}`,
        });
      const shareOf = async (uri: string) =>
        (await inFeed(olena, uri)) as unknown as {
          text: string;
          share: { post: { url: string; content: string } | null } | null;
        };
      const pathOf = (uri: string) => new URL(uri).pathname;
      const serveNote = (from: RemoteServer, note: { id: string }) =>
        from.serve(pathOf(note.id), { '@context': QUOTE_CONTEXT, ...note });
      /** A public Note of the sharer's neighbour, whom nobody here follows. */
      const neighbours = (fields: Record<string, unknown> = {}) =>
        noteBy(pletyvo, {
          attributedTo: pletyvo.neighbourId,
          cc: [`${pletyvo.neighbourId}/followers`],
          content: '<p>The original</p>',
          ...fields,
        });
      const asDocument = (note: object) => ({
        '@context': QUOTE_CONTEXT,
        ...note,
      });

      it('shows a post of the sharer’s server, read from there, and follows its edits and deletion', async () => {
        const original = noteBy(pletyvo, {
          attributedTo: pletyvo.neighbourId,
          cc: [`${pletyvo.neighbourId}/followers`],
          content: '<p>The original</p>',
        });
        serveNote(pletyvo, original);
        const created = watch('created');
        const share = shareNote(original.id);
        await sendShare('Create', share);
        await handled(created, 1);
        expect(await shareOf(share.id)).toMatchObject({
          text: 'Look',
          share: { post: { url: original.id, content: '<p>The original</p>' } },
        });
        // For the share alone: nobody here follows who wrote it.
        expect(await inFeed(olena, original.id)).toBeUndefined();

        const byNeighbour = (type: string, object: object) =>
          deliver(
            t,
            pletyvo,
            '/inbox',
            {
              ...remoteActivity(pletyvo, type, object),
              actor: pletyvo.neighbourId,
            },
            pletyvo.neighbourKeyId,
          );
        const updated = watch('updated');
        await byNeighbour('Update', {
          ...original,
          content: '<p>Reworded</p>',
          updated: '2026-12-02T10:00:00Z',
        });
        await handled(updated, 1);
        expect((await shareOf(share.id)).share?.post?.content).toBe(
          '<p>Reworded</p>',
        );
        const deleted = watch('deleted');
        await byNeighbour('Delete', { id: original.id, type: 'Tombstone' });
        await handled(deleted, 1);
        expect((await shareOf(share.id)).share).toEqual({ post: null });
      });

      it('asks no third server, and takes nothing that isn’t public or isn’t the post quoted', async () => {
        const third = noteBy(other);
        serveNote(other, third);
        const forFriends = noteBy(pletyvo, {
          attributedTo: pletyvo.neighbourId,
          to: [`${pletyvo.neighbourId}/followers`],
          cc: [],
        });
        serveNote(pletyvo, forFriends);
        // Its address answers a Note attributed to someone of another server.
        const forged = noteBy(pletyvo, { attributedTo: other.actorId });
        serveNote(pletyvo, forged);
        const missing = `${pletyvo.origin}/notes/missing`;

        const created = watch('created');
        const uris = [third.id, forFriends.id, forged.id, missing];
        const shares = uris.map((uri) => shareNote(uri));
        for (const share of shares) await sendShare('Create', share);
        await handled(created, shares.length);
        for (const [i, share] of shares.entries())
          expect(await shareOf(share.id)).toMatchObject({
            text: `Look\n\nRE: ${uris[i]}`,
            share: null,
          });
        expect(other.gets.some((get) => get.path === pathOf(third.id))).toBe(
          false,
        );
        for (const uri of uris) expect(await storedText(uri)).toBeUndefined();

        // Stored here only since: an edit of the share still counts.
        await send(other, 'Create', third);
        await handled(created, shares.length + 1);
        const updated = watch('updated');
        await sendShare('Update', {
          ...shares[0],
          content: `<p>Look again</p>${reLine(third.id)}`,
        });
        await handled(updated, 1);
        expect((await shareOf(shares[0].id)).text).toBe(
          `Look again\n\nRE: ${third.id}`,
        );
      });

      it('keeps the link to a post of a server that isn’t known to tell of its changes', async () => {
        const original = noteBy(remote, { attributedTo: remote.neighbourId });
        serveNote(remote, original);
        const share = noteBy(remote, {
          quoteUrl: original.id,
          content: `<p>Look</p>${reLine(original.id)}`,
        });
        const created = watch('created');
        await sendShare('Create', share, remote);
        await handled(created, 1);
        expect(await shareOf(share.id)).toMatchObject({
          text: `Look\n\nRE: ${original.id}`,
          share: null,
        });
        expect(await storedText(original.id)).toBeUndefined();
      });

      it('waits for a post its server can’t give right now', async () => {
        vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
        const original = neighbours();
        pletyvo.serve(pathOf(original.id), 503, asDocument(original));
        const share = shareNote(original.id);
        await sendShare('Create', share);
        await until(async () => !!(await shareOf(share.id)));
        expect(await shareOf(share.id)).toMatchObject({
          text: 'Look',
          share: { post: { url: original.id } },
        });
      }, 30_000);

      it('stores it as edited when it was, and takes no older edit after', async () => {
        const original = neighbours({
          content: '<p>Second words</p>',
          updated: '2026-12-02T10:00:00Z',
        });
        serveNote(pletyvo, original);
        const created = watch('created');
        const share = shareNote(original.id);
        await sendShare('Create', share);
        await handled(created, 1);
        const [row] = await t.app
          .get(DataSource)
          .query<{ at: Date }[]>(
            'SELECT edited_at AS at FROM posts WHERE uri = $1',
            [original.id],
          );
        expect(row.at.toISOString()).toBe('2026-12-02T10:00:00.000Z');
        const updated = watch('updated');
        await deliver(
          t,
          pletyvo,
          '/inbox',
          {
            ...remoteActivity(pletyvo, 'Update', {
              ...original,
              content: '<p>First words</p>',
              updated: '2026-12-01T12:00:00Z',
            }),
            actor: pletyvo.neighbourId,
          },
          pletyvo.neighbourKeyId,
        );
        await handled(updated, 1);
        expect(await storedText(original.id)).toBe('Second words');
      });

      it('takes what became of a post while it was being kept: a deletion, an edit', async () => {
        const gone = neighbours();
        pletyvo.serve(pathOf(gone.id), asDocument(gone), 410);
        const edited = neighbours();
        pletyvo.serve(
          pathOf(edited.id),
          asDocument(edited),
          asDocument({
            ...edited,
            content: '<p>Edited meanwhile</p>',
            updated: '2026-12-02T10:00:00Z',
          }),
        );
        const created = watch('created');
        const [ofGone, ofEdited] = [shareNote(gone.id), shareNote(edited.id)];
        await sendShare('Create', ofGone);
        await sendShare('Create', ofEdited);
        await handled(created, 2);
        await until(
          async () =>
            (await shareOf(ofGone.id)).share?.post === null &&
            (await shareOf(ofEdited.id)).share?.post?.content ===
              '<p>Edited meanwhile</p>',
        );
      });

      it('asks again what became of it while its server doesn’t say', async () => {
        vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
        vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
        const gone = neighbours();
        pletyvo.serve(pathOf(gone.id), asDocument(gone), 503, 410);
        const created = watch('created');
        const share = shareNote(gone.id);
        await sendShare('Create', share);
        await handled(created, 1);
        await until(async () => (await shareOf(share.id)).share?.post === null);
      }, 15_000);

      it('waits for the author of a post while their server can’t give them right now', async () => {
        vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
        const path = `/users/${newId()}`;
        pletyvo.serve(path, 503, pletyvo.personAt(path));
        const original = neighbours({
          attributedTo: `${pletyvo.origin}${path}`,
        });
        serveNote(pletyvo, original);
        const share = shareNote(original.id);
        await sendShare('Create', share);
        await until(async () => !!(await shareOf(share.id)));
        expect((await shareOf(share.id)).share?.post?.url).toBe(original.id);
      }, 30_000);

      it('keeps a post of a group on the group’s wall, and one that shares a post here as a share', async () => {
        const group = await t.app.get(ActorsService).upsertRemote({
          type: 'group',
          uri: `${pletyvo.origin}/groups/club`,
          domain: new URL(pletyvo.origin).host,
          username: 'club',
          inboxUrl: `${pletyvo.origin}/groups/club/inbox`,
          sharedInboxUrl: null,
          displayName: 'Club',
          summary: null,
          iconUrl: null,
          imageUrl: null,
          publicKeyPem: null,
        });
        const [me] = await t.app
          .get(DataSource)
          .query<{ id: string }[]>('SELECT id FROM actors WHERE uri = $1', [
            actorUri(t, olena),
          ]);
        await t.app.get(DataSource).getRepository(GroupMember).insert({
          groupActorId: group.id,
          memberActorId: me.id,
          role: 'member',
          status: 'active',
          joinedAt: new Date(),
        });
        const inGroup = neighbours({ cc: [group.uri], audience: group.uri });
        serveNote(pletyvo, inGroup);
        const own = await write(olena, 'Shared twice');
        const between = neighbours({
          quoteUrl: own.url,
          content: `<p>Between</p>${reLine(own.url)}`,
        });
        serveNote(pletyvo, between);
        const created = watch('created');
        await sendShare('Create', shareNote(inGroup.id));
        const last = shareNote(between.id);
        await sendShare('Create', last);
        await handled(created, 2);
        const [row] = await t.app
          .get(DataSource)
          .query<{ wall: string }[]>(
            'SELECT wall_actor_id AS wall FROM posts WHERE uri = $1',
            [inGroup.id],
          );
        expect(row.wall).toBe(group.id);
        expect(await storedText(between.id)).toBe('Between');
        expect((await shareOf(last.id)).share?.post).toMatchObject({
          id: own.id,
        });
      });

      it('takes the edits of a post that names a share, elsewhere, of a post here', async () => {
        const own = await write(olena, 'At the bottom');
        const between = noteBy(remote, {
          quoteUrl: own.url,
          content: `<p>Between</p>${reLine(own.url)}`,
        });
        const created = watch('created');
        // It comes before what it names, so it is no share.
        const early = noteBy(other, {
          quoteUrl: between.id,
          content: `<p>Early</p>${reLine(between.id)}`,
        });
        await sendShare('Create', early, other);
        await handled(created, 1);
        await sendShare('Create', between, remote);
        await handled(created, 2);
        const updated = watch('updated');
        await sendShare(
          'Update',
          { ...early, content: `<p>Later</p>${reLine(between.id)}` },
          other,
        );
        await handled(updated, 1);
        expect(await storedText(early.id)).toBe(`Later\n\nRE: ${between.id}`);
      });

      it('tells the servers that have a share here of a post’s edits and deletion', async () => {
        const maria = await registerUser(t);
        const own = await write(maria, 'Shared by Olena');
        await t
          .http()
          .post(`/api/v1/posts/${own.id}/shares`)
          .set(olena.auth)
          .send({ content: 'See' })
          .expect(201);
        const about = (type: string) =>
          remote.waitFor(
            (activity) =>
              activity.type === type &&
              (activity.object as Received | undefined)?.id === own.url,
          );
        await t
          .http()
          .patch(`/api/v1/posts/${own.id}`)
          .set(maria.auth)
          .send({ content: 'Reworded' })
          .expect(200);
        await about('Update');
        await t
          .http()
          .delete(`/api/v1/posts/${own.id}`)
          .set(maria.auth)
          .expect(204);
        await about('Delete');
        // Nobody there follows Maria: the post itself never went.
        expect(
          remote.received.some(
            (activity) =>
              activity.type === 'Create' &&
              (activity.object as Received | undefined)?.id === own.url,
          ),
        ).toBe(false);
      });
    });

    it('takes no edit that changes what a post shares', async () => {
      const own = await write(olena, 'Share me');
      const another = await write(olena, 'Not this one');
      const created = watch('created');
      const share = noteBy(remote, {
        quoteUrl: own.url,
        content: `<p>Shared</p>${reLine(own.url)}`,
      });
      const plain = noteBy(remote, { content: '<p>Plain</p>' });
      await sendQuoting('Create', share);
      await sendQuoting('Create', plain);
      await handled(created, 2);

      const updated = watch('updated');
      const refused = [
        // Its quote taken away, or another post quoted.
        { ...share, quoteUrl: undefined, content: '<p>Unquoted</p>' },
        {
          ...share,
          quoteUrl: another.url,
          content: `<p>Requoted</p>${reLine(another.url)}`,
        },
        // A post of its own made a share.
        {
          ...plain,
          quoteUrl: own.url,
          content: `<p>Quoting</p>${reLine(own.url)}`,
        },
      ];
      for (const note of refused) await sendQuoting('Update', note);
      await handled(updated, refused.length);
      expect(await inFeed(olena, share.id)).toMatchObject({
        text: 'Shared',
        share: { post: { id: own.id } },
      });
      expect(await inFeed(olena, plain.id)).toMatchObject({
        text: 'Plain',
        share: null,
      });

      // Still quoting what it shares: its words change.
      await sendQuoting('Update', {
        ...share,
        content: `<p>Reworded</p>${reLine(own.url)}`,
      });
      await handled(updated, refused.length + 1);
      expect(await inFeed(olena, share.id)).toMatchObject({
        text: 'Reworded',
        share: { post: { id: own.id } },
      });
    });

    it('follows the edits of a share once what it shares is gone, quoting it or nothing, but no other post', async () => {
      const own = await write(olena, 'Gone soon');
      const another = await write(olena, 'Not this one');
      const reshare = (
        await t
          .http()
          .post(`/api/v1/posts/${own.id}/shares`)
          .set(taras.auth)
          .send({ content: 'Seen this?' })
          .expect(201)
      ).body as { url: string };
      const created = watch('created');
      const share = noteBy(remote, {
        quoteUrl: own.url,
        content: `<p>Shared</p>${reLine(own.url)}`,
      });
      await sendQuoting('Create', share);
      await handled(created, 1);
      await t
        .http()
        .delete(`/api/v1/posts/${own.id}`)
        .set(olena.auth)
        .expect(204);

      // Still quoting it, or a share here of it: its words change.
      const updated = watch('updated');
      await sendQuoting('Update', {
        ...share,
        content: `<p>Still shared</p>${reLine(own.url)}`,
      });
      await handled(updated, 1);
      expect(await storedText(share.id)).toBe('Still shared');
      await sendQuoting('Update', {
        ...share,
        quoteUrl: reshare.url,
        content: `<p>Through a share</p>${reLine(reshare.url)}`,
      });
      await handled(updated, 2);
      expect(await storedText(share.id)).toBe('Through a share');

      // Quoting nothing, as Pletyvo sends a share of what is gone: its
      // words change too.
      await sendQuoting('Update', {
        ...share,
        quoteUrl: undefined,
        content: '<p>Unquoted</p>',
      });
      await handled(updated, 3);
      expect(await storedText(share.id)).toBe('Unquoted');

      // Another post quoted: dropped.
      await sendQuoting('Update', {
        ...share,
        quoteUrl: another.url,
        content: `<p>Requoted</p>${reLine(another.url)}`,
      });
      await handled(updated, 4);
      expect(await storedText(share.id)).toBe('Unquoted');
    });

    it('takes a quote of a post here that its sharer can’t share as a post of its own, line and all', async () => {
      const hidden = await registerUser(t);
      const theirs = await write(hidden, 'Hidden soon');
      await t
        .http()
        .patch('/api/v1/profiles/me/settings')
        .set(hidden.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);
      const forFriends = await write(olena, 'Friends only', 'followers');
      const gone = await write(olena, 'Gone soon');
      await t
        .http()
        .delete(`/api/v1/posts/${gone.id}`)
        .set(olena.auth)
        .expect(204);
      const commented = await write(olena, 'Commented');
      const said = (
        await t
          .http()
          .post(`/api/v1/posts/${commented.id}/comments`)
          .set(olena.auth)
          .send({ content: 'A comment' })
          .expect(201)
      ).body as { id: string };
      const saidUrl = commented.url.replace(commented.id, said.id);

      const created = watch('created');
      const quotes = [theirs.url, forFriends.url, gone.url, saidUrl].map(
        (url) => ({
          url,
          note: noteBy(remote, {
            quoteUrl: url,
            content: `<p>About it</p>${reLine(url)}`,
          }),
        }),
      );
      for (const { note } of quotes) await sendQuoting('Create', note);
      await handled(created, quotes.length);

      for (const { url, note } of quotes) {
        expect(await inFeed(olena, note.id)).toMatchObject({
          text: `About it\n\nRE: ${url}`,
          share: null,
        });
      }
    });
  });

  it('follows its author’s edits, and nobody else’s', async () => {
    const created = watch('created');
    const updated = watch('updated');
    const note = noteBy(remote, { content: '<p>First</p>' });
    await send(remote, 'Create', note);
    await handled(created, 1);

    await send(other, 'Update', { ...note, content: '<p>Not theirs</p>' });
    await handled(updated, 1);
    expect(await inFeed(olena, note.id)).toMatchObject({
      text: 'First',
      editedAt: null,
    });

    // Edited when its server says it was.
    await send(remote, 'Update', {
      ...note,
      content: '<p>Second</p>',
      updated: '2026-12-02T09:00:00Z',
    });
    await handled(updated, 2);
    const item = await inFeed(olena, note.id);
    expect(item?.text).toBe('Second');
    expect(item?.content).toBe('<p>Second</p>');
    expect(item?.editedAt).toBe('2026-12-02T09:00:00.000Z');

    // Never later than now.
    await send(remote, 'Update', {
      ...note,
      content: '<p>Third</p>',
      updated: '2999-01-01T00:00:00Z',
    });
    await handled(updated, 3);
    const later = await inFeed(olena, note.id);
    expect(later?.text).toBe('Third');
    expect(Date.parse(later!.editedAt!)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(later!.editedAt!)).toBeGreaterThan(
      Date.parse('2026-12-02T09:00:00Z'),
    );
  });

  it('takes no edit older than the one it has, whatever comes first', async () => {
    const { note } = await storedNote();
    const updated = watch('updated');
    await send(remote, 'Update', {
      ...note,
      content: '<p>Newer</p>',
      updated: '2026-12-02T10:02:00Z',
    });
    await handled(updated, 1);

    // Older ones that come later change nothing: neither its words, nor
    // whom it is for.
    await send(remote, 'Update', {
      ...note,
      content: '<p>Older</p>',
      updated: '2026-12-02T10:01:00Z',
    });
    await send(remote, 'Update', {
      ...note,
      to: [remote.followersId],
      cc: [],
      content: '<p>Older, for friends</p>',
      updated: '2026-12-02T10:01:30Z',
    });
    await send(remote, 'Update', {
      ...note,
      to: [actorUri(t, olena)],
      cc: [],
      content: '<p>Older, for her</p>',
      updated: '2026-12-02T10:01:45Z',
    });
    await handled(updated, 4);
    expect(await inFeed(olena, note.id)).toMatchObject({
      text: 'Newer',
      visibility: 'public',
      editedAt: '2026-12-02T10:02:00.000Z',
    });

    // A newer one does.
    await send(remote, 'Update', {
      ...note,
      content: '<p>Newest</p>',
      updated: '2026-12-02T10:03:00Z',
    });
    await handled(updated, 5);
    expect(await inFeed(olena, note.id)).toMatchObject({
      text: 'Newest',
      editedAt: '2026-12-02T10:03:00.000Z',
    });
  });

  it('follows an edit that makes a post or a comment for fewer people', async () => {
    const created = watch('created');
    const updated = watch('updated');
    const open = noteBy(remote, { content: '<p>Open</p>' });
    const openToo = noteBy(remote, { content: '<p>Open too</p>' });
    await send(remote, 'Create', open);
    await send(remote, 'Create', openToo);
    await handled(created, 2);
    const reply = noteBy(remote, {
      inReplyTo: open.id,
      content: '<p>Reply</p>',
    });
    await send(remote, 'Create', reply);
    await handled(created, 3);
    const { id } = (await inFeed(olena, open.id))!;
    const openTooId = (await inFeed(olena, openToo.id))!.id;
    const [{ id: replyId }] = await t.app
      .get(DataSource)
      .query<{ id: string }[]>('SELECT id FROM posts WHERE uri = $1', [
        reply.id,
      ]);
    const said = (
      await t
        .http()
        .post(`/api/v1/posts/${id}/comments`)
        .set(olena.auth)
        .send({ content: 'Mine' })
        .expect(201)
    ).body as { id: string };
    const emitted = vi.spyOn(t.app.get(EventEmitter2), 'emit');

    // For its author's friends now: Olena is one, so it stays, with its new
    // words, for them alone, and what is said under it with it.
    await send(remote, 'Update', {
      ...open,
      to: [remote.followersId],
      cc: [],
      content: '<p>Friends now</p>',
    });
    await handled(updated, 1);
    expect(await inFeed(olena, open.id)).toMatchObject({
      text: 'Friends now',
      visibility: 'followers',
    });
    await t.http().get(`/api/v1/posts/${id}`).set(taras.auth).expect(404);
    expect(await visibilityOf(said.id)).toBe('followers');
    expect(await visibilityOf(replyId)).toBe('followers');

    // For the people it names alone: a post is no post here any more, nor
    // a comment one for its post's readers. Both go, and are told gone.
    const olenas = actorUri(t, olena);
    await send(remote, 'Update', { ...openToo, to: [olenas], cc: [] });
    await send(remote, 'Update', { ...reply, to: [olenas], cc: [] });
    await handled(updated, 3);
    expect(await deletedHere(openToo.id)).toBe(true);
    expect(await deletedHere(reply.id)).toBe(true);
    expect(emitted).toHaveBeenCalledWith('post.deleted', {
      postId: openTooId,
    });
    expect(emitted).toHaveBeenCalledWith('comment.deleted', {
      postId: replyId,
    });
    expect(await deletedHere(open.id)).toBe(false);
  });

  describe('a friend’s posts for friends, once nobody here is their friend', () => {
    /** A server whose actor is nobody's friend here until a test makes them one. */
    let friend: RemoteServer;

    beforeEach(async () => {
      friend = await RemoteServer.start();
    });

    afterEach(() => friend.stop());

    /** A Note for `friend`'s friends, once stored here, and its post's id. */
    const forFriends = async (reader: Person) => {
      const created = watch('created');
      const note = noteBy(friend, { to: [friend.followersId], cc: [] });
      await send(friend, 'Create', note);
      await handled(created, 1);
      created.mockRestore();
      return { note, id: (await inFeed(reader, note.id))!.id };
    };

    const unfriend = (person: Person) =>
      t
        .http()
        .delete(`/api/v1/friends/${remoteHandle(friend)}`)
        .set(person.auth);

    /**
     * POSTs `activity` of `friend`'s server to `person`'s inbox, and waits
     * until RemoteFriendships has handled it (`handler`).
     */
    const endedThere = async (
      person: Person,
      handler: 'rejected' | 'undone',
      activity: object,
    ) => {
      const spy = vi.spyOn(t.app.get(RemoteFriendships), handler);
      expect(
        await deliver(
          t,
          friend,
          `/users/${person.account.username}/inbox`,
          activity,
        ),
      ).toBe(202);
      await handled(spy, 1);
      spy.mockRestore();
    };

    /**
     * Waits until `friend`'s server has the activity of `type` the app sends
     * as `person`, so none is left to send once it stops.
     */
    const got = (type: string, person: Person) =>
      friend.waitFor(
        (activity) =>
          activity.type === type && activity.actor === actorUri(t, person),
      );

    /** Waits until `friend`'s server is told `person` ended the friendship. */
    const toldEnded = async (person: Person) => {
      await got('Undo', person);
      await got('Reject', person);
    };

    it('go when a person here ends the friendship, before they are answered, for good', async () => {
      const ivan = await registerUser(t);
      await befriendRemote(t, ivan, friend);
      const { note, id } = await forFriends(ivan);
      const created = watch('created');
      const open = noteBy(friend);
      await send(friend, 'Create', open);
      await handled(created, 1);
      const openId = (await inFeed(ivan, open.id))!.id;
      const said = await t
        .http()
        .post(`/api/v1/posts/${id}/comments`)
        .set(ivan.auth)
        .send({ content: 'Mine' })
        .expect(201);

      // Ivan ends it: its edits and deletion would no longer reach here.
      // Gone with the friendship, in the same transaction, and told gone.
      const emitted = vi.spyOn(t.app.get(EventEmitter2), 'emit');
      await unfriend(ivan).expect(204);
      expect(await deletedHere(note.id)).toBe(true);
      expect(await deletedHere(said.body.id)).toBe(true);
      expect(emitted).toHaveBeenCalledWith('post.deleted', { postId: id });
      // Public ones stay, for anyone signed in here.
      expect(await deletedHere(open.id)).toBe(false);
      expect(emitted).not.toHaveBeenCalledWith('post.deleted', {
        postId: openId,
      });
      emitted.mockRestore();
      await t.http().get(`/api/v1/posts/${openId}`).set(ivan.auth).expect(200);

      // Friends again: the old one doesn't come back.
      await toldEnded(ivan);
      friend.received.splice(0);
      await befriendRemote(t, ivan, friend);
      await t.http().get(`/api/v1/posts/${id}`).set(ivan.auth).expect(404);
      expect(await inFeed(ivan, note.id)).toBeUndefined();
      await got('Accept', ivan);
    });

    it('go when their server ends the friendship, with an Undo or a Reject', async () => {
      const ivan = await registerUser(t);
      const { back } = await befriendRemote(t, ivan, friend);
      const undone = await forFriends(ivan);
      const emitted = vi.spyOn(t.app.get(EventEmitter2), 'emit');
      // An Undo of their Follow: gone once it is handled, and told gone.
      await endedThere(
        ivan,
        'undone',
        remoteActivity(friend, 'Undo', {
          id: back,
          type: 'Follow',
          actor: friend.actorId,
          object: actorUri(t, ivan),
        }),
      );
      expect(await deletedHere(undone.note.id)).toBe(true);
      expect(emitted).toHaveBeenCalledWith('post.deleted', {
        postId: undone.id,
      });

      // A Reject of Ivan's Follow: the same.
      await got('Undo', ivan);
      friend.received.splice(0);
      const { follow } = await befriendRemote(t, ivan, friend);
      const rejected = await forFriends(ivan);
      await endedThere(
        ivan,
        'rejected',
        remoteActivity(friend, 'Reject', follow),
      );
      expect(await deletedHere(rejected.note.id)).toBe(true);
      expect(emitted).toHaveBeenCalledWith('post.deleted', {
        postId: rejected.id,
      });
      expect(
        (await t.http().get('/api/v1/friends').set(ivan.auth).expect(200)).body
          .items,
      ).toEqual([]);
      await got('Reject', ivan);
      // Two friendships begun and ended with another server.
    }, 15_000);

    it('aren’t taken from a Create that waits while the friendship ends', async () => {
      const ivan = await registerUser(t);
      // The follow-back can establish the friendship before the Accept
      // finishes. Both Accept and unfriend call pair(), so let this Accept
      // finish before installing the one-shot gate for unfriend below.
      const accepted = vi.spyOn(t.app.get(RemoteFriendships), 'accepted');
      const { follow } = await befriendRemote(t, ivan, friend);
      await until(async () =>
        accepted.mock.calls.some(([, uri]) => uri === follow),
      );
      await handled(accepted, accepted.mock.calls.length);
      accepted.mockRestore();
      const db = t.app.get(DataSource);
      // The Create stops once it has checked the friendship and stored its
      // author.
      const actors = t.app.get(ActorsService);
      const upsertRemote = actors.upsertRemote.bind(actors);
      const create = gate();
      vi.spyOn(actors, 'upsertRemote').mockImplementationOnce(async (input) => {
        const author = await upsertRemote(input);
        await create.stop();
        return author;
      });
      const created = watch('created');
      const note = noteBy(friend, { to: [friend.followersId], cc: [] });
      await send(friend, 'Create', note);
      await create.stopped;
      // Ivan ends the friendship: it stops with both people's rows held.
      const follows = t.app.get(FollowsService);
      const pair = follows.pair.bind(follows);
      const ending = gate();
      vi.spyOn(follows, 'pair').mockImplementationOnce(async (...args) => {
        const found = await pair(...args);
        await ending.stop();
        return found;
      });
      const unfriended = unfriend(ivan)
        .expect(204)
        .then(() => undefined);
      try {
        await ending.stopped;
        // The Create goes on, and waits for the friendship's change to end.
        create.go();
        await until(async () => {
          const [{ waiting }] = await db.query<{ waiting: number }[]>(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity
              WHERE datname = current_database()
                AND wait_event_type = 'Lock' AND query LIKE '%FOR SHARE%'`,
          );
          return waiting > 0;
        });
      } finally {
        create.go();
        ending.go();
        await unfriended;
      }
      // Nobody here is their friend once it ends: it isn't taken.
      await handled(created, 1);
      expect(await storedCount(note.id)).toBe(0);
      await toldEnded(ivan);
    }, 15_000);

    it('go when an edit makes a public one for friends', async () => {
      const ivan = await registerUser(t);
      await befriendRemote(t, ivan, friend);
      const created = watch('created');
      const open = noteBy(friend);
      await send(friend, 'Create', open);
      await handled(created, 1);
      const { id } = (await inFeed(ivan, open.id))!;
      await unfriend(ivan).expect(204);
      expect(await deletedHere(open.id)).toBe(false);

      // Nobody here may read it once it is for their friends.
      const emitted = vi.spyOn(t.app.get(EventEmitter2), 'emit');
      const updated = watch('updated');
      await send(friend, 'Update', {
        ...open,
        to: [friend.followersId],
        cc: [],
      });
      await handled(updated, 1);
      expect(await deletedHere(open.id)).toBe(true);
      expect(emitted).toHaveBeenCalledWith('post.deleted', { postId: id });
      await toldEnded(ivan);
    });

    it('stay while someone else here is a friend of theirs', async () => {
      const ivan = await registerUser(t);
      const maria = await registerUser(t);
      await befriendRemote(t, ivan, friend);
      await befriendRemote(t, maria, friend);
      const { note, id } = await forFriends(maria);

      await unfriend(ivan).expect(204);
      expect(await deletedHere(note.id)).toBe(false);
      await t.http().get(`/api/v1/posts/${id}`).set(maria.auth).expect(200);
      await t.http().get(`/api/v1/posts/${id}`).set(ivan.auth).expect(404);

      // The last friend here ends it: they go.
      await unfriend(maria).expect(204);
      expect(await deletedHere(note.id)).toBe(true);
      await toldEnded(ivan);
      await toldEnded(maria);
    });

    it('stay, with the friendship, when deleting them fails', async () => {
      const ivan = await registerUser(t);
      await befriendRemote(t, ivan, friend);
      const { note, id } = await forFriends(ivan);
      // The database refuses to delete the post: the unfriend fails with it.
      const db = t.app.get(DataSource);
      await db.query(
        `CREATE FUNCTION refuse_deletion() RETURNS trigger LANGUAGE plpgsql
          AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`,
      );
      await db.query(
        `CREATE TRIGGER refuse_deletion BEFORE UPDATE OF deleted_at ON posts
          FOR EACH ROW WHEN (OLD.id = '${id}' AND NEW.deleted_at IS NOT NULL)
          EXECUTE FUNCTION refuse_deletion()`,
      );
      // The 500 is logged with its stack; not in this test's output.
      const quiet = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        await unfriend(ivan).expect(500);
      } finally {
        quiet.mockRestore();
        await db.query('DROP TRIGGER refuse_deletion ON posts');
        await db.query('DROP FUNCTION refuse_deletion()');
      }
      expect(
        (await t.http().get('/api/v1/friends').set(ivan.auth).expect(200)).body
          .items,
      ).toMatchObject([{ actor: { handle: remoteHandle(friend) } }]);
      await t.http().get(`/api/v1/posts/${id}`).set(ivan.auth).expect(200);

      // Tried again, it ends, and the post goes with it.
      await unfriend(ivan).expect(204);
      expect(await deletedHere(note.id)).toBe(true);
      await toldEnded(ivan);
    });
  });

  it('takes no edit that makes a post for more people, or moves it', async () => {
    const created = watch('created');
    const updated = watch('updated');
    const open = noteBy(remote, { content: '<p>Open</p>' });
    const forFriends = noteBy(remote, {
      to: [remote.followersId],
      cc: [],
      content: '<p>Friends</p>',
    });
    await send(remote, 'Create', open);
    await send(remote, 'Create', forFriends);
    await handled(created, 2);
    const reply = noteBy(remote, {
      inReplyTo: open.id,
      content: '<p>Reply</p>',
    });
    await send(remote, 'Create', reply);
    await handled(created, 3);
    expect(await storedText(reply.id)).toBe('Reply');

    const refused = [
      // Made a reply.
      { ...open, inReplyTo: forFriends.id, content: '<p>No</p>' },
      // Widened.
      { ...forFriends, to: [PUBLIC], content: '<p>No</p>' },
      // Moved under another post.
      { ...reply, inReplyTo: forFriends.id, content: '<p>No</p>' },
    ];
    for (const note of refused) await send(remote, 'Update', note);
    // The same people as before: taken.
    await send(remote, 'Update', { ...forFriends, content: '<p>Edited</p>' });
    await handled(updated, refused.length + 1);
    await Promise.all(updated.mock.results.map((result) => result.value));

    expect(await storedText(open.id)).toBe('Open');
    expect(await storedText(reply.id)).toBe('Reply');
    expect(await storedText(forFriends.id)).toBe('Edited');
  });

  it('follows its author’s deletion, and what was told about it goes', async () => {
    const created = watch('created');
    const deleted = watch('deleted');
    const note = noteBy(remote);
    await send(remote, 'Create', note);
    await handled(created, 1);
    const { id } = (await inFeed(olena, note.id))!;
    // Olena comments on it, and Taras likes her comment: she is told.
    const comment = await t
      .http()
      .post(`/api/v1/posts/${id}/comments`)
      .set(olena.auth)
      .send({ content: 'Nice' })
      .expect(201);
    await t
      .http()
      .put(`/api/v1/posts/${comment.body.id}/like`)
      .set(taras.auth)
      .expect(200);
    const notifications = async () =>
      (await t.http().get('/api/v1/notifications').set(olena.auth).expect(200))
        .body.items as { type: string; post: { id: string } | null }[];
    await until(async () =>
      (await notifications()).some((n) => n.type === 'like'),
    );

    const tombstone = { id: note.id, type: 'Tombstone' };
    await send(other, 'Delete', tombstone);
    await handled(deleted, 1);
    await t.http().get(`/api/v1/posts/${id}`).set(olena.auth).expect(200);

    await send(remote, 'Delete', tombstone);
    await handled(deleted, 2);
    expect(await inFeed(olena, note.id)).toBeUndefined();
    await t.http().get(`/api/v1/posts/${id}`).set(olena.auth).expect(404);
    await t
      .http()
      .get(`/api/v1/posts/${comment.body.id}`)
      .set(olena.auth)
      .expect(404);
    await until(async () =>
      (await notifications()).every((n) => n.type !== 'like'),
    );
  });

  it('serves a comment on a friend’s post as a reply to it, to the post’s readers when it isn’t public', async () => {
    const created = watch('created');
    const note = noteBy(remote);
    await send(remote, 'Create', note);
    await handled(created, 1);
    const { id } = (await inFeed(olena, note.id))!;
    const said = (
      await t
        .http()
        .post(`/api/v1/posts/${id}/comments`)
        .set(olena.auth)
        .send({ content: 'Hello from here' })
        .expect(201)
    ).body as { id: string };
    const config: ConfigService<Env, true> = t.app.get(ConfigService);
    const fetchUnsigned = () =>
      t
        .http()
        .get(`/posts/${said.id}`)
        .set('Host', config.get('INSTANCE_DOMAIN', { infer: true }))
        .set('Accept', 'application/activity+json');
    const fetchNote = async () =>
      Note.fromJsonLd((await fetchUnsigned().expect(200)).body);

    const reply = await fetchNote();
    expect(reply.attributionId?.href).toBe(actorUri(t, olena));
    expect(reply.replyTargetId?.href).toBe(note.id);
    expect(reply.toIds.map(String)).toEqual([PUBLIC]);
    expect(reply.ccIds.map(String)).toEqual([
      `${actorUri(t, olena)}/followers`,
      remote.actorId,
    ]);

    // Were the post for its author's friends only, the comment would be
    // for them, and its author, as its server names them, and not for
    // Olena's followers: served to its author alone, asking with a signed
    // request, whose server knows who they are, and to nobody else.
    await t.app
      .get(DataSource)
      .query(`UPDATE posts SET visibility = 'followers' WHERE id = $1`, [id]);
    await fetchUnsigned().expect(404);
    expect((await signedGet(t, other, `/posts/${said.id}`)).status).toBe(404);
    const signed = await signedGet(t, remote, `/posts/${said.id}`);
    expect(signed.status).toBe(200);
    const narrowed = await Note.fromJsonLd(signed.body);
    expect(narrowed.toIds.map(String)).toEqual([
      remote.followersId,
      remote.actorId,
    ]);
    expect(narrowed.ccIds).toEqual([]);

    // While that server can't say who they are, it is served to nobody,
    // and the log names no address there.
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    vi.spyOn(t.app.get(FederatedPosts), 'followersOf').mockRejectedValueOnce(
      new FetchError(remote.actorId, `HTTP 503: ${remote.actorId}`),
    );
    expect((await signedGet(t, remote, `/posts/${said.id}`)).status).toBe(404);
    const logged = error.mock.calls.map((call) => call.join('\n')).join('\n');
    expect(logged).toContain('Serving a post failed: FetchError');
    expect(logged).not.toContain(remote.origin);
  });

  it('answers a failure while serving a post as a failure, not as no post', async () => {
    const own = (
      await t
        .http()
        .post('/api/v1/walls/me/posts')
        .set(olena.auth)
        .send({ content: 'Served', visibility: 'public' })
        .expect(201)
    ).body as { id: string; url: string };
    // Its delivery has read it already.
    await remote.waitFor(
      (activity) =>
        activity.type === 'Create' &&
        (activity.object as Received | undefined)?.id === own.url,
    );
    const config: ConfigService<Env, true> = t.app.get(ConfigService);
    const fetchNote = () =>
      t
        .http()
        .get(`/posts/${own.id}`)
        .set('Host', config.get('INSTANCE_DOMAIN', { infer: true }))
        .set('Accept', 'application/activity+json');

    // The database fails while it is read: a 500, which other servers try
    // again, not a 404, which they may take for its deletion.
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    vi.spyOn(t.app.get(MediaService), 'images').mockRejectedValueOnce(
      new Error('Connection terminated unexpectedly'),
    );
    expect((await fetchNote()).status).toBe(500);
    await fetchNote().expect(200);
  });

  describe('posts on someone else’s wall', () => {
    it('sends what is written on her wall to her friends’ servers, with what becomes of it', async () => {
      const wallPolicy = (value: string) =>
        t
          .http()
          .patch('/api/v1/profiles/me/settings')
          .set(olena.auth)
          .send({ wallPolicy: value })
          .expect(200);
      await wallPolicy('signed_in');
      const name = olena.account.username;
      const { id, url } = (
        await t
          .http()
          .post(`/api/v1/walls/${name}/posts`)
          .set(taras.auth)
          .send({ content: 'On her wall' })
          .expect(201)
      ).body as { id: string; url: string };
      const about = (type: string) =>
        remote.waitFor(
          (activity) =>
            activity.type === type &&
            (activity.object as Received | undefined)?.id === url,
        );
      expect(await about('Create')).toMatchObject({
        actor: actorUri(t, taras),
        object: { audience: actorUri(t, olena) },
      });
      const said = (
        await t
          .http()
          .post(`/api/v1/posts/${id}/comments`)
          .set(taras.auth)
          .send({ content: 'And this' })
          .expect(201)
      ).body as { id: string };
      await remote.waitFor(
        (activity) =>
          activity.type === 'Create' &&
          String((activity.object as Received | undefined)?.id).endsWith(
            said.id,
          ),
      );
      // She takes it off her wall.
      await t.http().delete(`/api/v1/posts/${id}`).set(olena.auth).expect(204);
      await about('Delete');
    });

    it('withdraws a post from her wall after she hid her profile from other servers', async () => {
      const maria = await registerUser(t);
      await befriendRemote(t, maria, remote);
      const settings = (fields: object) =>
        t
          .http()
          .patch('/api/v1/profiles/me/settings')
          .set(maria.auth)
          .send(fields)
          .expect(200);
      await settings({ wallPolicy: 'signed_in' });
      const { id, url } = (
        await t
          .http()
          .post(`/api/v1/walls/${maria.account.username}/posts`)
          .set(taras.auth)
          .send({ content: 'Soon gone' })
          .expect(201)
      ).body as { id: string; url: string };
      const about = (type: string) =>
        remote.waitFor(
          (activity) =>
            activity.type === type &&
            (activity.object as Received | undefined)?.id === url,
        );
      await about('Create');
      await settings({ profileVisibility: 'signed_in' });
      await t.http().delete(`/api/v1/posts/${id}`).set(maria.auth).expect(204);
      await about('Delete');
    });

    it('withdraws a comment under a post on her wall after its author hid their profile', async () => {
      const [author, commenter] = [
        await registerUser(t),
        await registerUser(t),
      ];
      const settings = (who: Person, fields: object) =>
        t
          .http()
          .patch('/api/v1/profiles/me/settings')
          .set(who.auth)
          .send(fields)
          .expect(200);
      await settings(olena, { wallPolicy: 'signed_in' });
      const post = (
        await t
          .http()
          .post(`/api/v1/walls/${olena.account.username}/posts`)
          .set(author.auth)
          .send({ content: 'On her wall' })
          .expect(201)
      ).body as { id: string };
      const said = (
        await t
          .http()
          .post(`/api/v1/posts/${post.id}/comments`)
          .set(commenter.auth)
          .send({ content: 'Soon gone' })
          .expect(201)
      ).body as { id: string };
      const about = (type: string) =>
        remote.waitFor(
          (activity) =>
            activity.type === type &&
            String((activity.object as Received | undefined)?.id).endsWith(
              said.id,
            ),
        );
      await about('Create');
      await settings(author, { profileVisibility: 'signed_in' });
      await t
        .http()
        .delete(`/api/v1/posts/${said.id}`)
        .set(commenter.auth)
        .expect(204);
      await about('Delete');
    });

    it('shows what others wrote on a friend’s wall there, edits too, and only what that server says is there', async () => {
      const by = (
        from: RemoteServer,
        type: string,
        object: object,
        actor: string,
        key: string,
      ) =>
        deliver(
          t,
          from,
          '/inbox',
          { ...remoteActivity(from, type, object), actor },
          key,
        );
      const created = watch('created');
      const onWall = noteBy(remote, {
        attributedTo: remote.neighbourId,
        audience: remote.actorId,
        cc: [remote.actorId],
        content: '<p>Hello, neighbour</p>',
      });
      const send = (type: string, note: object) =>
        by(remote, type, note, remote.neighbourId, remote.neighbourKeyId);
      await send('Create', onWall);
      // Another server says it is on that wall; or it isn't for everyone.
      const claimed = noteBy(stranger, { audience: remote.actorId });
      await by(stranger, 'Create', claimed, stranger.actorId, stranger.keyId);
      const quiet = noteBy(remote, {
        attributedTo: remote.neighbourId,
        audience: remote.actorId,
        to: [remote.actorId],
        cc: [],
      });
      await send('Create', quiet);
      await handled(created, 3);
      expect(await inFeed(olena, onWall.id)).toMatchObject({
        text: 'Hello, neighbour',
        wall: { handle: remoteHandle(remote) },
      });
      expect(await storedText(claimed.id)).toBeUndefined();
      expect(await storedText(quiet.id)).toBeUndefined();
      // Not a friend of the wall's owner.
      expect(await inFeed(taras, onWall.id)).toBeUndefined();

      const updated = watch('updated');
      await send('Update', {
        ...onWall,
        content: '<p>Edited</p>',
        updated: '2026-12-02T10:00:00Z',
      });
      await send('Update', {
        ...onWall,
        audience: undefined,
        content: '<p>Moved</p>',
        updated: '2026-12-03T10:00:00Z',
      });
      await handled(updated, 2);
      expect((await inFeed(olena, onWall.id))?.text).toBe('Edited');
    });
  });

  describe('likes of posts on other servers', () => {
    const like = (by: Person, id: string) =>
      t.http().put(`/api/v1/posts/${id}/like`).set(by.auth).expect(200);
    const unlike = (by: Person, id: string) =>
      t.http().delete(`/api/v1/posts/${id}/like`).set(by.auth).expect(200);

    /** The activities the app hands Fedify to send from now on. */
    const sending = () => {
      const calls = sendCalls();
      return () => calls().map((call) => call[2]);
    };

    it('sends a like there, and an Undo of it when it is taken back', async () => {
      const { note, id } = await storedNote();
      const liker = actorUri(t, olena);
      const isLike = (activity: Received) =>
        activity.type === 'Like' &&
        activity.actor === liker &&
        activity.object === note.id;

      await like(olena, id);
      const first = await remote.waitFor(isLike);
      expect(first.id).toMatch(`${liker}#likes/`);

      await unlike(olena, id);
      const undo = await remote.waitFor(
        (activity) =>
          activity.type === 'Undo' &&
          (activity.object as Received | undefined)?.id === first.id,
      );
      expect(undo).toMatchObject({
        actor: liker,
        object: { type: 'Like', id: first.id, actor: liker, object: note.id },
      });
      expect(undo.id).toMatch(`${liker}#undos/`);

      // Liked again, it is a new Like: the first one is undone there.
      await like(olena, id);
      const second = await remote.waitFor(
        (activity) => isLike(activity) && activity.id !== first.id,
      );
      expect(second.id).toMatch(`${liker}#likes/`);
    });

    it('sends the Undo of a like once its liker hides their profile, and no new Like', async () => {
      const { note, id } = await storedNote();
      const fan = await registerUser(t);
      const liker = actorUri(t, fan);
      await like(fan, id);
      const first = await remote.waitFor(
        (activity) =>
          activity.type === 'Like' &&
          activity.actor === liker &&
          activity.object === note.id,
      );
      await t
        .http()
        .patch('/api/v1/profiles/me/settings')
        .set(fan.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);

      await unlike(fan, id);
      const undo = await remote.waitFor(
        (activity) =>
          activity.type === 'Undo' &&
          (activity.object as Received | undefined)?.id === first.id,
      );
      expect(undo).toMatchObject({
        actor: liker,
        object: { type: 'Like', id: first.id, actor: liker, object: note.id },
      });

      // Liking again starts something new: nothing goes while hidden.
      const sent = sending();
      const liked = vi.spyOn(t.app.get(LikeFederation), 'liked');
      await like(fan, id);
      await handled(liked, 1);
      expect(sent()).toEqual([]);
    });

    it('sends nothing for a like of a post here', async () => {
      const { note, id } = await storedNote();
      // By someone nobody on another server follows: nothing goes out.
      const author = await registerUser(t);
      const here = (
        await t
          .http()
          .post('/api/v1/walls/me/posts')
          .set(author.auth)
          .send({ content: 'Here', visibility: 'public' })
          .expect(201)
      ).body as { id: string };
      const sent = sending();
      const liked = vi.spyOn(t.app.get(LikeFederation), 'liked');

      // The like here records nothing to send; the like of the post on the
      // other server goes, and only it.
      await like(olena, here.id);
      await like(olena, id);
      await handled(liked, 1);
      expect(liked.mock.calls.map(([event]) => event.postId)).toEqual([id]);
      const likes = sent().filter((activity) => activity instanceof Like);
      expect(likes.map((activity) => activity.objectId?.href)).toEqual([
        note.id,
      ]);
      const [row] = await t.app
        .get(DataSource)
        .query<{ uri: string | null }[]>(
          'SELECT uri FROM post_likes WHERE post_id = $1',
          [here.id],
        );
      expect(row).toEqual({ uri: null });
      // Delivered before the app closes, which would cut the delivery off.
      await remote.waitFor(
        (activity) =>
          activity.type === 'Like' &&
          activity.actor === actorUri(t, olena) &&
          activity.object === note.id,
      );
    });
  });

  describe('comments between servers', () => {
    interface CommentItem {
      id: string;
      postId: string;
      author: { handle: string };
      text: string;
      content: string;
      editedAt: string | null;
      likes: { count: number };
      permissions: { edit: boolean; delete: boolean };
    }
    interface NotificationItem {
      type: string;
      actors: { handle: string }[];
      post: { id: string } | null;
      comment: { id: string; excerpt: string } | null;
    }

    /** The ActivityPub id of a post or comment here. */
    const uriOf = (id: string) =>
      `${(t.app.get(ConfigService) as ConfigService<Env, true>).get('INSTANCE_URL', { infer: true })}/posts/${id}`;

    const write = async (
      by: Person,
      fields: { content: string; visibility?: string },
      wall = 'me',
    ) =>
      (
        await t
          .http()
          .post(`/api/v1/walls/${wall}/posts`)
          .set(by.auth)
          .send(fields)
          .expect(201)
      ).body as { id: string };

    const commentOn = async (by: Person, postId: string, content: string) =>
      (
        await t
          .http()
          .post(`/api/v1/posts/${postId}/comments`)
          .set(by.auth)
          .send({ content })
          .expect(201)
      ).body as { id: string };

    const commentsOf = async (by: Person, postId: string) =>
      (
        await t
          .http()
          .get(`/api/v1/posts/${postId}/comments`)
          .set(by.auth)
          .expect(200)
      ).body.items as CommentItem[];

    const notificationsOf = async (of: Person) =>
      (await t.http().get('/api/v1/notifications').set(of.auth).expect(200))
        .body.items as NotificationItem[];

    /** Notification rows about the comment, shown or not. */
    const toldAbout = async (commentId: string) => {
      const [{ count }] = await t.app
        .get(DataSource)
        .query<{ count: number }[]>(
          'SELECT count(*)::int AS count FROM notifications WHERE comment_id = $1',
          [commentId],
        );
      return count;
    };

    /** Waits until `from`'s inbox has a `type` activity of the object `uri`. */
    const receivedAbout = (from: RemoteServer, type: string, uri: string) =>
      from.waitFor(
        (activity) =>
          activity.type === type &&
          (activity.object as Received | undefined)?.id === uri,
      );

    it('sends a comment on a friend’s post to its server, then its edit and its deletion', async () => {
      const { note, id } = await storedNote();
      const olenas = actorUri(t, olena);
      const said = await commentOn(olena, id, 'Hello there');
      const uri = uriOf(said.id);

      const create = await receivedAbout(remote, 'Create', uri);
      expect(create).toMatchObject({
        id: `${uri}#create`,
        actor: olenas,
        object: {
          type: 'Note',
          attributedTo: olenas,
          inReplyTo: note.id,
          content: '<p>Hello there</p>',
        },
      });

      await t
        .http()
        .patch(`/api/v1/posts/${said.id}`)
        .set(olena.auth)
        .send({ content: 'Changed' })
        .expect(200);
      const update = await receivedAbout(remote, 'Update', uri);
      expect(update).toMatchObject({
        actor: olenas,
        object: { inReplyTo: note.id, content: '<p>Changed</p>' },
      });

      await t
        .http()
        .delete(`/api/v1/posts/${said.id}`)
        .set(olena.auth)
        .expect(204);
      const deleted = await receivedAbout(remote, 'Delete', uri);
      expect(deleted).toMatchObject({
        id: `${uri}#delete`,
        actor: olenas,
        object: { id: uri, type: 'Tombstone' },
      });
    });

    it('tells the server of a comment’s author when she deletes it under her post', async () => {
      const own = await write(olena, { content: 'Mine' });
      const created = watch('created');
      const [removed, kept] = ['Remove me', 'Theirs to delete'].map((text) =>
        noteBy(remote, { inReplyTo: uriOf(own.id), content: `<p>${text}</p>` }),
      );
      await send(remote, 'Create', removed);
      await send(remote, 'Create', kept);
      await handled(created, 2);
      const comment = (await commentsOf(olena, own.id)).find(
        (c) => c.text === 'Remove me',
      )!;
      await t
        .http()
        .delete(`/api/v1/posts/${comment.id}`)
        .set(olena.auth)
        .expect(204);

      const isRemove = (activity: Received) => activity.type === 'Remove';
      const remove = await remote.waitFor(isRemove);
      expect(remove).toMatchObject({
        id: `${uriOf(own.id)}#removes/${comment.id}`,
        actor: actorUri(t, olena),
        to: remote.actorId,
        object: removed.id,
        target: uriOf(own.id),
      });
      // To its author alone, not to the shared inbox.
      expect(
        remote.posts.find(({ activity }) => isRemove(activity))?.path,
      ).toBe('/actor/inbox');

      // Its author's own deletion isn't told back.
      const deleted = watch('deleted');
      await send(remote, 'Delete', { id: kept.id, type: 'Tombstone' });
      await handled(deleted, 1);
      expect(remote.received.filter(isRemove)).toHaveLength(1);
    });

    it('drops a comment the author of its post there removed, on nobody else’s word', async () => {
      const { note, id } = await storedNote();
      const elsewhere = await storedNote();
      const said = await commentOn(olena, id, 'Under theirs');
      const uri = uriOf(said.id);
      await receivedAbout(remote, 'Create', uri);
      const handledRemovals = vi.spyOn(
        t.app.get(RemotePosts),
        'commentRemoved',
      );
      const remove = (from: RemoteServer, target: string) => ({
        ...remoteActivity(from, 'Remove', uri),
        target,
      });

      // Another server, a neighbour of the author, and another post of theirs.
      await deliver(t, stranger, '/inbox', remove(stranger, note.id));
      await deliver(
        t,
        remote,
        '/inbox',
        { ...remove(remote, note.id), actor: remote.neighbourId },
        remote.neighbourKeyId,
      );
      await deliver(t, remote, '/inbox', remove(remote, elsewhere.note.id));
      await until(async () => settled(handledRemovals) === 3);
      expect(await commentsOf(olena, id)).toHaveLength(1);

      await deliver(t, remote, '/inbox', remove(remote, note.id));
      await until(async () => (await commentsOf(olena, id)).length === 0);
      // Gone there already: nothing is sent back.
      expect(
        remote.received.some(
          (activity) =>
            activity.type === 'Delete' &&
            (activity.object as Received | undefined)?.id === uri,
        ),
      ).toBe(false);
    });

    it('sends the comments on her post to her friends’ servers, hers and others’', async () => {
      const own = await write(olena, { content: 'Mine' });
      await receivedAbout(remote, 'Create', uriOf(own.id));
      const hers = await commentOn(olena, own.id, 'On my own post');
      const tarass = await commentOn(taras, own.id, 'On hers');

      for (const [said, by] of [
        [hers, olena],
        [tarass, taras],
      ] as const) {
        const create = await receivedAbout(remote, 'Create', uriOf(said.id));
        expect(create).toMatchObject({
          actor: actorUri(t, by),
          object: { inReplyTo: uriOf(own.id) },
        });
      }
    });

    it('sends her post for friends, and what is said under it, to her friends’ servers alone, for them alone', async () => {
      // Petro is her friend here; Taras's friend's server is no friend's.
      const petro = await registerUser(t);
      await t
        .http()
        .post('/api/v1/friends/requests')
        .set(olena.auth)
        .send({ address: petro.account.username })
        .expect(200);
      await t
        .http()
        .post(`/api/v1/friends/requests/${olena.account.username}/accept`)
        .set(petro.auth)
        .expect(200);
      const calls = sendCalls();
      const olenas = actorUri(t, olena);
      const followers = `${olenas}/followers`;

      const own = await write(olena, {
        content: 'For friends',
        visibility: 'followers',
      });
      const create = await receivedAbout(remote, 'Create', uriOf(own.id));
      expect(addressing(create)).toEqual({ to: [followers], cc: [] });
      expect(addressing(create.object as Received)).toEqual({
        to: [followers],
        cc: [],
      });

      const said = await commentOn(petro, own.id, 'Under it');
      const comment = await receivedAbout(remote, 'Create', uriOf(said.id));
      expect(comment).toMatchObject({
        actor: actorUri(t, petro),
        object: { inReplyTo: uriOf(own.id) },
      });
      expect(addressing(comment.object as Received)).toEqual({
        to: [followers, olenas],
        cc: [],
      });
      await t
        .http()
        .delete(`/api/v1/posts/${said.id}`)
        .set(petro.auth)
        .expect(204);
      const deleted = await receivedAbout(remote, 'Delete', uriOf(said.id));
      expect(addressing(deleted)).toEqual({ to: [followers, olenas], cc: [] });

      // Each to her friend's own inbox, never to Taras's friend's server.
      const about = calls().filter(([, , activity]) =>
        [uriOf(own.id), uriOf(said.id)].some((uri) =>
          (activity as { id: URL }).id.href.startsWith(uri),
        ),
      );
      expect(about).toHaveLength(3);
      for (const [, recipients, , options] of about) {
        expect((recipients as { id: URL }[]).map((r) => r.id.href)).toEqual([
          remote.actorId,
        ]);
        expect(options).toMatchObject({ preferSharedInbox: false });
      }
    });

    it('takes what is said under a friend’s post for friends by its own server’s people, as by its friends', async () => {
      const created = watch('created');
      const forFriends = noteBy(remote, { to: [remote.followersId], cc: [] });
      await send(remote, 'Create', forFriends);
      await handled(created, 1);
      const { id } = (await inFeed(olena, forFriends.id))!;
      // Someone else on its server, which decides who reads it there, and
      // someone elsewhere, nobody's friend here; each for the post's
      // readers, as Pletyvo addresses a comment under it. The neighbour's
      // word for its author alone is no comment.
      const forItsReaders = {
        to: [remote.followersId, remote.actorId],
        cc: [],
      };
      const neighbours = noteBy(remote, {
        attributedTo: remote.neighbourId,
        inReplyTo: forFriends.id,
        ...forItsReaders,
        content: '<p>Next door</p>',
      });
      const direct = noteBy(remote, {
        attributedTo: remote.neighbourId,
        inReplyTo: forFriends.id,
        to: [remote.actorId],
        cc: [],
      });
      for (const note of [neighbours, direct]) {
        expect(
          await deliver(
            t,
            remote,
            '/inbox',
            {
              ...remoteActivity(remote, 'Create', note),
              actor: remote.neighbourId,
            },
            remote.neighbourKeyId,
          ),
        ).toBe(202);
      }
      const strangers = noteBy(stranger, {
        inReplyTo: forFriends.id,
        ...forItsReaders,
      });
      await send(stranger, 'Create', strangers);
      await handled(created, 4);
      expect(await storedCount(direct.id)).toBe(0);
      expect(await storedCount(strangers.id)).toBe(0);
      expect((await commentsOf(olena, id)).map((c) => c.text)).toEqual([
        'Next door',
      ]);

      // Olena's comment there, which the neighbour likes.
      const said = await commentOn(olena, id, 'Mine');
      const liked = vi.spyOn(t.app.get(InboxHandlers), 'like');
      expect(
        await deliver(
          t,
          remote,
          '/inbox',
          {
            ...remoteActivity(remote, 'Like', uriOf(said.id)),
            actor: remote.neighbourId,
          },
          remote.neighbourKeyId,
        ),
      ).toBe(202);
      await handled(liked, 1);
      const mine = (await commentsOf(olena, id)).find((c) => c.id === said.id);
      expect(mine?.likes.count).toBe(1);
      // Delivered before the app closes, which would cut the delivery off.
      await receivedAbout(remote, 'Create', uriOf(said.id));
    });

    it('sends a comment on a friend’s post for friends to its server, for the post’s readers, then its edit and its deletion', async () => {
      const created = watch('created');
      const forFriends = noteBy(remote, { to: [remote.followersId], cc: [] });
      await send(remote, 'Create', forFriends);
      await handled(created, 1);
      const { id } = (await inFeed(olena, forFriends.id))!;
      const calls = sendCalls();
      const said = await commentOn(olena, id, 'Between friends');
      const uri = uriOf(said.id);
      // For whom its server says reads the post, its author's followers
      // (their friends there), and its author: never for Olena's followers.
      const forItsReaders = {
        to: [remote.followersId, remote.actorId],
        cc: [],
      };

      const create = await receivedAbout(remote, 'Create', uri);
      expect(create).toMatchObject({
        actor: actorUri(t, olena),
        object: { inReplyTo: forFriends.id, content: '<p>Between friends</p>' },
      });
      expect(addressing(create)).toEqual(forItsReaders);
      expect(addressing(create.object as Received)).toEqual(forItsReaders);
      await t
        .http()
        .patch(`/api/v1/posts/${said.id}`)
        .set(olena.auth)
        .send({ content: 'Changed' })
        .expect(200);
      const update = await receivedAbout(remote, 'Update', uri);
      expect(addressing(update)).toEqual(forItsReaders);
      expect(addressing(update.object as Received)).toEqual(forItsReaders);
      await t
        .http()
        .delete(`/api/v1/posts/${said.id}`)
        .set(olena.auth)
        .expect(204);
      const deleted = await receivedAbout(remote, 'Delete', uri);
      expect(addressing(deleted)).toEqual(forItsReaders);

      // Each to the author's own inbox, which tells their server whom.
      const about = calls().filter(([, , activity]) =>
        (activity as { id: URL }).id.href.startsWith(uri),
      );
      expect(about).toHaveLength(3);
      for (const [, recipients, , options] of about) {
        expect((recipients as { id: URL }[]).map((r) => r.id.href)).toEqual([
          remote.actorId,
        ]);
        expect(options).toMatchObject({ preferSharedInbox: false });
      }
    });

    it('sends an answer to a comment to who wrote it, and takes one the same way', async () => {
      const own = await write(olena, { content: 'Mine' });
      const created = watch('created');
      const theirs = noteBy(stranger, {
        inReplyTo: uriOf(own.id),
        content: '<p>A question</p>',
      });
      await send(stranger, 'Create', theirs);
      await handled(created, 1);
      const [question] = await commentsOf(olena, own.id);

      const answer = await t
        .http()
        .post(`/api/v1/posts/${own.id}/comments`)
        .set(taras.auth)
        .send({ content: 'An answer', replyTo: question.id })
        .expect(201);
      const uri = uriOf(answer.body.id);
      const create = await receivedAbout(stranger, 'Create', uri);
      expect(create).toMatchObject({
        object: { inReplyTo: theirs.id, context: uriOf(own.id) },
      });
      expect(JSON.stringify(create.cc ?? create.object)).toContain(
        stranger.actorId,
      );

      // Back to it, and to a comment that never came here.
      const back = noteBy(stranger, {
        inReplyTo: uri,
        content: '<p>Thanks</p>',
      });
      await send(stranger, 'Create', back);
      const lost = noteBy(stranger, {
        inReplyTo: `${stranger.origin}/notes/never-sent`,
        context: uriOf(own.id),
        content: '<p>Lost</p>',
      });
      await send(stranger, 'Create', lost);
      await handled(created, 3);
      const all = (await commentsOf(olena, own.id)) as unknown as {
        text: string;
        replyTo: { id: string } | null;
      }[];
      expect(all.find((c) => c.text === 'Thanks')?.replyTo?.id).toBe(
        answer.body.id,
      );
      expect(all.find((c) => c.text === 'Lost')?.replyTo).toBeNull();
      await until(async () =>
        (await notificationsOf(taras)).some(
          (n) => (n as { type?: string }).type === 'reply',
        ),
      );
    });

    it('tells who was answered that the answer is deleted, though the post is hidden since', async () => {
      const author = await registerUser(t);
      const own = await write(author, { content: 'Mine' });
      const created = watch('created');
      const theirs = noteBy(stranger, {
        inReplyTo: uriOf(own.id),
        content: '<p>A question</p>',
      });
      await send(stranger, 'Create', theirs);
      await handled(created, 1);
      const [question] = await commentsOf(author, own.id);
      const answer = await t
        .http()
        .post(`/api/v1/posts/${own.id}/comments`)
        .set(taras.auth)
        .send({ content: 'An answer', replyTo: question.id })
        .expect(201);
      const uri = uriOf(answer.body.id);
      await receivedAbout(stranger, 'Create', uri);
      await t
        .http()
        .patch('/api/v1/profiles/me/settings')
        .set(author.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);
      await t
        .http()
        .delete(`/api/v1/posts/${answer.body.id as string}`)
        .set(taras.auth)
        .expect(204);
      await receivedAbout(stranger, 'Delete', uri);
    });

    it('takes a reply from another server under the post it replies to, once, and tells its author', async () => {
      const own = await write(olena, { content: 'Mine' });
      const created = watch('created');
      const reply = noteBy(remote, {
        inReplyTo: uriOf(own.id),
        content: '<p>From <b>afar</b><script>alert(1)</script></p>',
      });
      await send(remote, 'Create', reply);
      await send(remote, 'Create', reply);
      await handled(created, 2);

      expect(await storedCount(reply.id)).toBe(1);
      const [comment] = await commentsOf(olena, own.id);
      expect(comment).toMatchObject({
        postId: own.id,
        author: { handle: remoteHandle(remote) },
        text: 'From afar',
        content: '<p>From afar</p>',
        editedAt: null,
        // Nobody here edits it; the post's author may still delete it.
        permissions: { edit: false, delete: true },
      });
      const aboutIt = async () =>
        (await notificationsOf(olena)).filter((n) => n.post?.id === own.id);
      await until(async () => (await aboutIt()).length > 0);
      expect(await aboutIt()).toMatchObject([
        {
          actors: [{ handle: remoteHandle(remote) }],
          post: { id: own.id },
          comment: { id: comment.id, excerpt: 'From afar' },
        },
      ]);

      // A reply to one of its comments goes under the post too; from
      // anyone, as the post is for everyone.
      const tarass = await commentOn(taras, own.id, 'Hi');
      const nested = noteBy(stranger, {
        inReplyTo: uriOf(tarass.id),
        content: '<p>Under a comment</p>',
      });
      await send(stranger, 'Create', nested);
      await handled(created, 3);
      expect((await commentsOf(olena, own.id)).map((c) => c.text)).toEqual([
        'Under a comment',
        'Hi',
        'From afar',
      ]);
      // Delivered before the app closes, which would cut the delivery off.
      await receivedAbout(remote, 'Create', uriOf(tarass.id));
    });

    it('takes replies to a post from another server stored here', async () => {
      const { note, id } = await storedNote();
      const created = watch('created');
      const reply = noteBy(stranger, {
        inReplyTo: note.id,
        content: '<p>Me too</p>',
      });
      await send(stranger, 'Create', reply);
      await handled(created, 1);

      expect(await commentsOf(olena, id)).toMatchObject([
        {
          author: { handle: remoteHandle(stranger) },
          text: 'Me too',
        },
      ]);
    });

    it('takes no reply on a group’s wall, where its author may not read, or to nothing', async () => {
      const slug = `fp_group_${process.pid}`.slice(0, 30);
      await t
        .http()
        .post('/api/v1/groups')
        .set(olena.auth)
        .send({ slug, name: 'Group' })
        .expect(201);
      const onGroup = await write(olena, { content: 'In the group' }, slug);
      // Friends only: her friend may reply, Taras's friend may not.
      const forFriends = await write(olena, {
        content: 'For friends',
        visibility: 'followers',
      });
      const gone = await write(olena, { content: 'Gone' });
      await t
        .http()
        .delete(`/api/v1/posts/${gone.id}`)
        .set(olena.auth)
        .expect(204);

      const created = watch('created');
      const refused = [
        noteBy(remote, { inReplyTo: uriOf(onGroup.id) }),
        noteBy(remote, { inReplyTo: uriOf(gone.id) }),
        noteBy(remote, { inReplyTo: `${remote.origin}/notes/unknown` }),
      ];
      for (const note of refused) await send(remote, 'Create', note);
      const notAFriend = noteBy(other, { inReplyTo: uriOf(forFriends.id) });
      await send(other, 'Create', notAFriend);
      refused.push(notAFriend);
      // Addressed as Pletyvo sends a comment on a post that isn't public:
      // to the post's readers, its author's followers, and its author.
      const fromFriend = noteBy(remote, {
        inReplyTo: uriOf(forFriends.id),
        to: [`${actorUri(t, olena)}/followers`, actorUri(t, olena)],
        cc: [],
        content: '<p>As a friend</p>',
      });
      await send(remote, 'Create', fromFriend);
      await handled(created, 5);

      for (const { id } of refused) expect(await storedCount(id)).toBe(0);
      expect(await commentsOf(olena, forFriends.id)).toMatchObject([
        { text: 'As a friend', author: { handle: remoteHandle(remote) } },
      ]);
    });

    it('takes a reply to a public post only if it is for everyone, listed or not', async () => {
      const own = await write(olena, { content: 'Mine' });
      const created = watch('created');
      // Mentions only, or for its author's followers: not for whoever
      // reads the post, as a comment under it would be.
      const direct = noteBy(remote, {
        inReplyTo: uriOf(own.id),
        to: [actorUri(t, olena)],
        cc: [],
      });
      const forFollowers = noteBy(remote, {
        inReplyTo: uriOf(own.id),
        to: [remote.followersId],
        cc: [actorUri(t, olena)],
      });
      // Unlisted: for everyone, only kept out of public timelines.
      const unlisted = noteBy(remote, {
        inReplyTo: uriOf(own.id),
        to: [remote.followersId],
        cc: [PUBLIC],
        content: '<p>Unlisted</p>',
      });
      for (const note of [direct, forFollowers, unlisted])
        await send(remote, 'Create', note);
      await handled(created, 3);

      expect(await storedCount(direct.id)).toBe(0);
      expect(await storedCount(forFollowers.id)).toBe(0);
      expect((await commentsOf(olena, own.id)).map((c) => c.text)).toEqual([
        'Unlisted',
      ]);
    });

    it('takes a reply to a post for friends only if it is for the post’s readers', async () => {
      const forFriends = await write(olena, {
        content: 'For friends',
        visibility: 'followers',
      });
      const olenas = actorUri(t, olena);
      const [created, updated] = [watch('created'), watch('updated')];
      // Mentions only, or for its own author's followers: neither is for
      // the post's readers, who would all read it as a comment under it.
      const direct = noteBy(remote, {
        inReplyTo: uriOf(forFriends.id),
        to: [olenas],
        cc: [],
      });
      const forTheirFollowers = noteBy(remote, {
        inReplyTo: uriOf(forFriends.id),
        to: [remote.followersId],
        cc: [olenas],
      });
      // For her friends, as Pletyvo addresses it, or for everyone.
      const forHerFriends = noteBy(remote, {
        inReplyTo: uriOf(forFriends.id),
        to: [`${olenas}/followers`, olenas],
        cc: [],
        content: '<p>For her friends</p>',
      });
      const forEveryone = noteBy(remote, {
        inReplyTo: uriOf(forFriends.id),
        content: '<p>For everyone</p>',
      });
      for (const note of [
        direct,
        forTheirFollowers,
        forHerFriends,
        forEveryone,
      ])
        await send(remote, 'Create', note);
      await handled(created, 4);

      expect(await storedCount(direct.id)).toBe(0);
      expect(await storedCount(forTheirFollowers.id)).toBe(0);
      const comments = await commentsOf(olena, forFriends.id);
      expect(comments.map((c) => c.text).sort()).toEqual([
        'For everyone',
        'For her friends',
      ]);
      // She is told of those two alone.
      for (const { id } of comments)
        await until(async () => (await toldAbout(id)) === 1);
      const [{ told }] = await t.app
        .get(DataSource)
        .query<{ told: number }[]>(
          'SELECT count(*)::int AS told FROM notifications WHERE post_id = $1',
          [forFriends.id],
        );
      expect(told).toBe(2);

      // An edit for the same people is taken; one that makes it for its
      // author alone takes it away: it is no longer for the post's readers.
      await send(remote, 'Update', {
        ...forHerFriends,
        content: '<p>Edited</p>',
      });
      await handled(updated, 1);
      expect(await storedText(forHerFriends.id)).toBe('Edited');
      await send(remote, 'Update', {
        ...forHerFriends,
        to: [olenas],
        content: '<p>Narrowed</p>',
      });
      await handled(updated, 2);
      expect(await deletedHere(forHerFriends.id)).toBe(true);
      const herFriends = comments.find((c) => c.text === 'For her friends')!;
      await until(async () => (await toldAbout(herFriends.id)) === 0);
    });

    it('takes no reply to a post of someone other servers may not see', async () => {
      const closed = await registerUser(t);
      await t
        .http()
        .patch('/api/v1/profiles/me/settings')
        .set(closed.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);
      const hidden = await write(closed, { content: 'For people here' });
      const created = watch('created');
      const reply = noteBy(remote, { inReplyTo: uriOf(hidden.id) });
      await send(remote, 'Create', reply);
      await handled(created, 1);

      expect(await storedCount(reply.id)).toBe(0);
      expect(await notificationsOf(closed)).toEqual([]);
    });

    it('follows the edits and deletion of a reply from another server, its own author’s only', async () => {
      const own = await write(olena, { content: 'Mine' });
      const record = vi.spyOn(t.app.get(ActivityLog), 'record');
      const [created, updated, deleted] = [
        watch('created'),
        watch('updated'),
        watch('deleted'),
      ];
      const reply = noteBy(remote, {
        inReplyTo: uriOf(own.id),
        content: '<p>Short</p>',
      });
      await send(remote, 'Create', reply);
      await handled(created, 1);
      const [comment] = await commentsOf(olena, own.id);
      await until(async () => (await toldAbout(comment.id)) === 1);

      await send(other, 'Update', { ...reply, content: '<p>Not theirs</p>' });
      await handled(updated, 1);
      // Longer than a comment may be: cut to a comment's length.
      await send(remote, 'Update', {
        ...reply,
        content: `<p>${'word '.repeat(1000)}</p>`,
      });
      await handled(updated, 2);
      const [edited] = await commentsOf(olena, own.id);
      expect(edited.editedAt).not.toBeNull();
      expect(Array.from(edited.text).length).toBeLessThanOrEqual(
        MAX_COMMENT_LENGTH,
      );
      expect(Array.from(edited.text).length).toBeGreaterThan(
        MAX_COMMENT_LENGTH - 10,
      );
      expect(edited.text).toMatch(/^word word .*…$/);

      const tombstone = { id: reply.id, type: 'Tombstone' };
      await send(other, 'Delete', tombstone);
      await handled(deleted, 1);
      expect(await commentsOf(olena, own.id)).toHaveLength(1);
      await send(remote, 'Delete', tombstone);
      await handled(deleted, 2);
      expect(await commentsOf(olena, own.id)).toEqual([]);
      await until(async () => (await toldAbout(comment.id)) === 0);

      const ids = {
        actorId: expect.any(String),
        postId: own.id,
        commentId: comment.id,
      };
      expect(
        record.mock.calls.filter(([event]) => event.startsWith('federation.')),
      ).toEqual([
        ['federation.commented', ids],
        ['federation.comment_updated', ids],
        ['federation.comment_deleted', ids],
      ]);
    });
  });

  describe('reactions to comments between servers', () => {
    const LITEPUB = {
      EmojiReact: 'http://litepub.social/ns#EmojiReact',
    };
    const instanceUrl = () =>
      (t.app.get(ConfigService) as ConfigService<Env, true>).get(
        'INSTANCE_URL',
        { infer: true },
      );
    /** The ActivityPub id of a post or comment here. */
    const uriOf = (id: string) => `${instanceUrl()}/posts/${id}`;
    const react = (by: Person, id: string, emoji: string) =>
      t
        .http()
        .put(`/api/v1/posts/${id}/reaction`)
        .set(by.auth)
        .send({ emoji })
        .expect(200);
    const unreact = (by: Person, id: string) =>
      t.http().delete(`/api/v1/posts/${id}/reaction`).set(by.auth).expect(200);
    const reactionsOn = async (by: Person, postId: string, commentId: string) =>
      (
        (
          await t
            .http()
            .get(`/api/v1/posts/${postId}/comments`)
            .set(by.auth)
            .expect(200)
        ).body.items as {
          id: string;
          reactions: { items: { emoji: string; count: number }[] };
        }[]
      ).find((item) => item.id === commentId)?.reactions.items;
    /** A post of Olena's, and her own comment on it. */
    const olenasComment = async () => {
      const open = (
        await t
          .http()
          .post('/api/v1/walls/me/posts')
          .set(olena.auth)
          .send({ content: 'React here', visibility: 'public' })
          .expect(201)
      ).body as { id: string };
      const said = (
        await t
          .http()
          .post(`/api/v1/posts/${open.id}/comments`)
          .set(olena.auth)
          .send({ content: 'This one' })
          .expect(201)
      ).body as { id: string };
      return { open, said };
    };
    let reactions = 0;
    /** An EmojiReact of `object` by `from`'s actor. */
    const emojiReact = (
      from: RemoteServer,
      object: string,
      content: string,
      fields: Record<string, unknown> = {},
    ) => {
      reactions += 1;
      return {
        '@context': ['https://www.w3.org/ns/activitystreams', LITEPUB],
        id: `${from.origin}/reactions/${reactions}`,
        type: 'EmojiReact',
        actor: from.actorId,
        object,
        content,
        ...fields,
      };
    };
    const undoOf = (react: ReturnType<typeof emojiReact>) => ({
      '@context': ['https://www.w3.org/ns/activitystreams', LITEPUB],
      id: `${react.id}#undo`,
      type: 'Undo',
      actor: react.actor,
      object: {
        id: react.id,
        type: 'EmojiReact',
        actor: react.actor,
        object: react.object,
      },
    });
    /** Delivers to the shared inbox, and waits until `method` handled it. */
    const delivered = async (
      method: 'emojiReact' | 'undo',
      from: RemoteServer,
      activity: object,
    ) => {
      const spy = vi.spyOn(t.app.get(InboxHandlers), method);
      const before = spy.mock.results.length;
      expect(await deliver(t, from, '/inbox', activity)).toBe(202);
      await until(async () => spy.mock.results.length > before);
      await spy.mock.results[before].value;
    };

    it('sends a reaction to a comment written there, the one it replaces taken back first, and its Undo', async () => {
      const { note, id } = await storedNote();
      const created = watch('created');
      const reply = noteBy(remote, {
        inReplyTo: note.id,
        content: '<p>React to me</p>',
      });
      await send(remote, 'Create', reply);
      await handled(created, 1);
      const [stored] = (
        await t
          .http()
          .get(`/api/v1/posts/${id}/comments`)
          .set(olena.auth)
          .expect(200)
      ).body.items as { id: string }[];
      const reactor = actorUri(t, olena);
      const isReact = (activity: Received, content: string) =>
        activity.type === 'EmojiReact' &&
        activity.actor === reactor &&
        activity.object === reply.id &&
        activity.content === content;

      await react(olena, stored.id, '🔥');
      const first = await remote.waitFor((activity) => isReact(activity, '🔥'));
      expect(first.id).toMatch(`${reactor}#reactions/`);
      expect([first.to].flat()).toEqual([remote.actorId]);

      await react(olena, stored.id, '😂');
      const second = await remote.waitFor((activity) =>
        isReact(activity, '😂'),
      );
      const ids = remote.received.map((activity) => activity.id);
      const replaced = remote.received.find(
        (activity) =>
          activity.type === 'Undo' &&
          (activity.object as Received | undefined)?.id === first.id,
      );
      expect(replaced).toMatchObject({
        actor: reactor,
        object: { type: 'EmojiReact', id: first.id, object: reply.id },
      });
      expect(ids.indexOf(replaced!.id)).toBeLessThan(ids.indexOf(second.id));

      await unreact(olena, stored.id);
      const undo = await remote.waitFor(
        (activity) =>
          activity.type === 'Undo' &&
          (activity.object as Received | undefined)?.id === second.id,
      );
      expect(undo).toMatchObject({
        actor: reactor,
        object: { type: 'EmojiReact', id: second.id, content: '😂' },
      });
    });

    it('stores a reaction to a comment here, replaces it with a newer one, and tells its author', async () => {
      const { open, said } = await olenasComment();
      await delivered(
        'emojiReact',
        remote,
        emojiReact(remote, uriOf(said.id), '👍'),
      );
      expect(await reactionsOn(olena, open.id, said.id)).toEqual([
        { emoji: '👍', count: 1, mine: false },
      ]);
      await until(async () => {
        const items = (
          await t.http().get('/api/v1/notifications').set(olena.auth)
        ).body.items as { type: string; emoji: string | null }[];
        return items.some(
          (item) => item.type === 'reaction' && item.emoji === '👍',
        );
      });

      await delivered(
        'emojiReact',
        remote,
        emojiReact(remote, uriOf(said.id), '❤️'),
      );
      expect(await reactionsOn(olena, open.id, said.id)).toEqual([
        { emoji: '❤️', count: 1, mine: false },
      ]);
    });

    it('drops a custom emoji, two emoji, and a reaction to a post', async () => {
      const { open, said } = await olenasComment();
      await delivered(
        'emojiReact',
        remote,
        emojiReact(remote, uriOf(said.id), ':blobcat:', {
          tag: [
            {
              type: 'Emoji',
              name: ':blobcat:',
              icon: {
                type: 'Image',
                url: `${remote.origin}/emoji/blobcat.png`,
              },
            },
          ],
        }),
      );
      await delivered(
        'emojiReact',
        remote,
        emojiReact(remote, uriOf(said.id), '👍👍'),
      );
      await delivered(
        'emojiReact',
        remote,
        emojiReact(remote, uriOf(open.id), '👍'),
      );
      expect(await reactionsOn(olena, open.id, said.id)).toEqual([]);
      const rows = (await t.app
        .get(DataSource)
        .query(`SELECT 1 FROM post_reactions WHERE post_id = ANY($1)`, [
          [open.id, said.id],
        ])) as unknown[];
      expect(rows).toEqual([]);
    });

    it('drops an EmojiReact that is not one emoji, and keeps the reaction it had', async () => {
      const { open, said } = await olenasComment();
      await delivered(
        'emojiReact',
        remote,
        emojiReact(remote, uriOf(said.id), '😂'),
      );
      for (const content of [
        '',
        'nice',
        '<p>🔥</p>',
        '🔥 ',
        '🔥🔥',
        '🇦🇦',
        '\u2764',
        '\u202e👍',
        '👍\u200d👍',
        '👍'.repeat(17),
        'a'.repeat(5_000),
      ])
        await delivered(
          'emojiReact',
          remote,
          emojiReact(remote, uriOf(said.id), content),
        );
      // No content at all.
      await delivered('emojiReact', remote, {
        ...emojiReact(remote, uriOf(said.id), ''),
        content: undefined,
      });
      expect(await reactionsOn(olena, open.id, said.id)).toEqual([
        { emoji: '😂', count: 1, mine: false },
      ]);
      const notified = async () =>
        (
          (await t.http().get('/api/v1/notifications').set(olena.auth)).body
            .items as {
            type: string;
            emoji: string | null;
            comment: { id: string } | null;
          }[]
        )
          .filter(
            (item) => item.type === 'reaction' && item.comment?.id === said.id,
          )
          .map((item) => item.emoji);
      await until(async () => (await notified()).length > 0);
      expect(await notified()).toEqual(['😂']);
    });

    it('takes a reaction back with an Undo of it, and keeps one undone before it came undone', async () => {
      const { open, said } = await olenasComment();
      const first = emojiReact(remote, uriOf(said.id), '😮');
      await delivered('emojiReact', remote, first);
      await delivered('undo', remote, undoOf(first));
      expect(await reactionsOn(olena, open.id, said.id)).toEqual([]);

      // Its Undo came first: the EmojiReact that comes later stays undone.
      const late = emojiReact(remote, uriOf(said.id), '😢');
      await delivered('undo', remote, undoOf(late));
      await delivered('emojiReact', remote, late);
      expect(await reactionsOn(olena, open.id, said.id)).toEqual([]);
    });
  });
});
