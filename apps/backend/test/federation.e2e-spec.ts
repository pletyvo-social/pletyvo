import { ConfigService } from '@nestjs/config';
import { I18nService } from '@nestjs/i18n';
import { generateCryptoKeyPair } from '@fedify/fedify';
import type { MockInstance } from 'vitest';
import { Group, Note, Person } from '@fedify/vocab';
import { DataSource } from 'typeorm';
import { ActorsService } from '../src/actors/actors.service.js';
import { newId } from '../src/common/ids.js';
import type { Env } from '../src/config/env.schema.js';
import { FederationDelivery } from '../src/federation/federation.delivery.js';
import { FederationService } from '../src/federation/federation.service.js';
import { InboxHandlers } from '../src/federation/inbox.handlers.js';
import { UndoneLikesCleanup } from '../src/federation/undone-likes.cleanup.js';
import { FollowsService } from '../src/follows/follows.service.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { geotaggedJpeg } from './support/images.js';
import { signedGet } from './support/remote-friends.js';
import { type Received, RemoteServer } from './support/remote-server.js';

type Person_ = Awaited<ReturnType<typeof registerUser>>;

const AP = 'application/activity+json';

let groups = 0;
const newSlug = () => {
  groups += 1;
  return `fed_group_${process.pid}_${groups}`.slice(0, 30);
};

describe('Federation (e2e)', () => {
  let t: TestApp;
  let remote: RemoteServer;
  let base: string;
  let domain: string;

  beforeAll(async () => {
    t = await createTestApp();
    remote = await RemoteServer.start();
    const config: ConfigService<Env, true> = t.app.get(ConfigService);
    base = config.get('INSTANCE_URL', { infer: true });
    domain = config.get('INSTANCE_DOMAIN', { infer: true });
  });

  afterAll(async () => {
    await t.app.close();
    await remote.stop();
  });

  /** A request as another server makes it, to the instance's own host. */
  const get = (path: string, accept = AP) =>
    t.http().get(path).set('Host', domain).set('Accept', accept);

  /** The path and query of one of the app's addresses. */
  const pathOf = (url: string) => {
    const { pathname, search } = new URL(url);
    return pathname + search;
  };

  const createGroup = async (owner: Person_) => {
    const slug = newSlug();
    await t
      .http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: `Group ${slug}`, description: 'We make things.' })
      .expect(201);
    return slug;
  };

  const post = async (
    by: Person_,
    wall: string,
    content: string,
    visibility = 'public',
  ) =>
    (
      await t
        .http()
        .post(`/api/v1/walls/${wall}/posts`)
        .set(by.auth)
        .send({ content, visibility })
        .expect(201)
    ).body as { id: string; url: string };

  const comment = async (by: Person_, postId: string, content: string) =>
    (
      await t
        .http()
        .post(`/api/v1/posts/${postId}/comments`)
        .set(by.auth)
        .send({ content })
        .expect(201)
    ).body as { id: string };

  const hideProfile = (person: Person_) =>
    t
      .http()
      .patch('/api/v1/profiles/me/settings')
      .set(person.auth)
      .send({ profileVisibility: 'signed_in' })
      .expect(200);

  /**
   * POSTs a signed activity to an inbox of the app, from `from` (the remote
   * server unless given), signed with its actor's key unless `privateKey`.
   */
  const deliver = async (
    path: string,
    activity: object,
    {
      privateKey,
      from = remote,
      keyId,
    }: { privateKey?: CryptoKey; from?: RemoteServer; keyId?: string } = {},
  ) => {
    const { headers, body } = await from.sign(
      `${base}${path}`,
      activity,
      privateKey,
      keyId,
    );
    const res = await t
      .http()
      .post(path)
      .set(headers)
      .set('Host', domain)
      .send(body);
    return res.status;
  };

  const followersCount = async (path: string) =>
    (await get(`${path}/followers`).expect(200)).body.totalItems as number;

  const until = async (check: () => Promise<boolean>) => {
    const deadline = Date.now() + 10_000;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error('Timed out');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  describe('WebFinger and actors', () => {
    it('resolves @user@domain to a valid Person', async () => {
      const person = await registerUser(t);
      const name = person.account.username;
      await t
        .http()
        .patch('/api/v1/profiles/me')
        .set(person.auth)
        .send({ displayName: 'Олена', summary: 'Hello <world>' })
        .expect(200);

      const finger = await t
        .http()
        .get('/.well-known/webfinger')
        .query({ resource: `acct:${name}@${domain}` })
        .expect(200);
      expect(finger.body.subject).toBe(`acct:${name}@${domain}`);
      const self = (
        finger.body.links as { rel: string; type?: string; href: string }[]
      ).find((link) => link.rel === 'self');
      expect(self).toMatchObject({ type: AP, href: `${base}/users/${name}` });

      const res = await get(pathOf(self!.href)).expect(200);
      expect(res.headers['content-type']).toContain(
        'application/activity+json',
      );
      // Any web page may read it, without cookies.
      expect(res.headers['access-control-allow-origin']).toBe('*');
      expect(res.headers['access-control-allow-credentials']).toBeUndefined();
      const actor = await Person.fromJsonLd(res.body);
      const id = `${base}/users/${name}`;
      expect(actor.id?.href).toBe(id);
      expect(actor.preferredUsername).toBe(name);
      expect(actor.name?.toString()).toBe('Олена');
      expect(actor.summary?.toString()).toBe('<p>Hello &lt;world&gt;</p>');
      expect(actor.inboxId?.href).toBe(`${id}/inbox`);
      expect(actor.outboxId?.href).toBe(`${id}/outbox`);
      expect(actor.followersId?.href).toBe(`${id}/followers`);
      expect(actor.endpoints?.sharedInbox?.href).toBe(`${base}/inbox`);
      // Key ids are fixed fragments of the actor's address (docs/urls.md).
      expect(actor.publicKeyId?.href).toBe(`${id}#main-key`);
      expect(actor.assertionMethodIds.map((key) => key.href)).toEqual([
        `${id}#multikey-1`,
        `${id}#multikey-2`,
      ]);
      expect(res.body.publicKey.owner).toBe(id);
      expect(res.body.publicKey.publicKeyPem).toContain('BEGIN PUBLIC KEY');

      // How many follow, not who.
      const followers = await get(`/users/${name}/followers`).expect(200);
      expect(followers.body.totalItems).toBe(0);
      expect(followers.body.orderedItems ?? []).toEqual([]);
    });

    it('resolves @group@domain to a valid Group', async () => {
      const owner = await registerUser(t);
      const slug = await createGroup(owner);

      const finger = await t
        .http()
        .get('/.well-known/webfinger')
        .query({ resource: `acct:${slug}@${domain}` })
        .expect(200);
      const self = (finger.body.links as { rel: string; href: string }[]).find(
        (link) => link.rel === 'self',
      );
      expect(self?.href).toBe(`${base}/groups/${slug}`);

      const res = await get(`/groups/${slug}`).expect(200);
      const group = await Group.fromJsonLd(res.body);
      expect(group.id?.href).toBe(`${base}/groups/${slug}`);
      expect(group.preferredUsername).toBe(slug);
      expect(group.name?.toString()).toBe(`Group ${slug}`);
      expect(group.summary?.toString()).toBe('<p>We make things.</p>');
      expect(group.publicKeyId?.href).toBe(`${base}/groups/${slug}#main-key`);
    });

    it('answers the same JSON whatever Accept-Language says', async () => {
      const person = await registerUser(t);
      const path = `/users/${person.account.username}`;
      const uk = await get(path).set('Accept-Language', 'uk').expect(200);
      const en = await get(path).set('Accept-Language', 'en').expect(200);
      expect(en.text).toBe(uk.text);
      expect(uk.headers['content-language']).toBeUndefined();
      expect(uk.headers.vary ?? '').not.toMatch(/accept-language/i);
      const finger = (lang: string) =>
        t
          .http()
          .get('/.well-known/webfinger')
          .query({ resource: `acct:${person.account.username}@${domain}` })
          .set('Accept-Language', lang)
          .expect(200);
      expect((await finger('en')).text).toBe((await finger('uk')).text);
    });

    it('sends browsers to the web app', async () => {
      const person = await registerUser(t);
      const name = person.account.username;
      await get(`/users/${name}`, 'text/html')
        .expect(302)
        .expect('Location', `${t.origin}/u/${name}`);
      await get('/groups/some_group', 'text/html')
        .expect(302)
        .expect('Location', `${t.origin}/g/some_group`);
      // XHTML is a page too, even when ActivityPub would do as well.
      await get(
        `/users/${name}`,
        'application/xhtml+xml,application/activity+json;q=0.9',
      )
        .expect(302)
        .expect('Location', `${t.origin}/u/${name}`);
    });

    it('shows of a person whose profile is for signed-in people only their name, a small avatar and their keys', async () => {
      const person = await registerUser(t);
      const name = person.account.username;
      const avatar = (
        await t
          .http()
          .post('/api/v1/media')
          .set(person.auth)
          .field('kind', 'avatar')
          .attach('file', await geotaggedJpeg(), 'photo.jpg')
          .expect(201)
      ).body as { id: string; url: string; smallUrl: string };
      await t
        .http()
        .patch('/api/v1/profiles/me')
        .set(person.auth)
        .send({
          displayName: 'Олена',
          summary: 'Hello',
          avatarMediaId: avatar.id,
        })
        .expect(200);
      const { id } = await post(person, 'me', 'Before hiding');
      const before = (await get(`/users/${name}`).expect(200)).body;
      await hideProfile(person);

      await t
        .http()
        .get('/.well-known/webfinger')
        .query({ resource: `acct:${name}@${domain}` })
        .expect(404);
      // Their actor keeps what checks what they still send (the Undo or
      // Delete of what they started), and who they are: their name and a
      // small avatar, so the people of other servers they meet (in a group
      // there) see who it is. Nothing else: the address of their followers
      // collection is named, and not served (404 below).
      const actorId = `${base}/users/${name}`;
      const res = await get(`/users/${name}`).expect(200);
      expect(Object.keys(res.body).sort()).toEqual([
        '@context',
        'assertionMethod',
        'endpoints',
        'followers',
        'icon',
        'id',
        'inbox',
        'name',
        'preferredUsername',
        'publicKey',
        'type',
      ]);
      expect(res.body).toMatchObject({
        preferredUsername: name,
        name: 'Олена',
        icon: { type: 'Image', url: avatar.smallUrl },
      });
      const actor = await Person.fromJsonLd(res.body);
      expect(actor.id?.href).toBe(actorId);
      expect(actor.followersId?.href).toBe(`${actorId}/followers`);
      expect(actor.inboxId?.href).toBe(`${actorId}/inbox`);
      expect(actor.endpoints?.sharedInbox?.href).toBe(`${base}/inbox`);
      const key = await actor.getPublicKey();
      expect(key?.id?.href).toBe(`${actorId}#main-key`);
      expect(key?.ownerId?.href).toBe(actorId);
      // The same keys as before (each may carry its own @context now).
      expect(res.body).toMatchObject({
        publicKey: before.publicKey,
        assertionMethod: before.assertionMethod,
      });
      await get(`/users/${name}/outbox`).expect(404);
      await get(`/users/${name}/outbox?cursor=`).expect(404);
      await get(`/users/${name}/followers`).expect(404);
      await get(`/posts/${id}`).expect(404);
    });
  });

  describe('posts', () => {
    it('serves public posts as Notes, and nothing else', async () => {
      const author = await registerUser(t);
      const name = author.account.username;
      const open = await post(author, 'me', 'Hello, fediverse');
      const wallOnly = await post(author, 'me', 'Stays here', 'wall_only');
      const followers = await post(author, 'me', 'Friends', 'followers');
      const deleted = await post(author, 'me', 'Gone soon');
      await t
        .http()
        .delete(`/api/v1/posts/${deleted.id}`)
        .set(author.auth)
        .expect(204);

      const res = await get(pathOf(open.url)).expect(200);
      // The same for everyone: caches may keep it as before.
      expect(res.headers['cache-control']).toBeUndefined();
      const note = await Note.fromJsonLd(res.body);
      expect(note.id?.href).toBe(`${base}/posts/${open.id}`);
      expect(note.attributionId?.href).toBe(`${base}/users/${name}`);
      expect(note.content?.toString()).toBe('<p>Hello, fediverse</p>');
      expect(note.toIds.map(String)).toEqual([
        'https://www.w3.org/ns/activitystreams#Public',
      ]);
      expect(note.audienceId).toBeNull();

      await get(`/posts/${wallOnly.id}`).expect(404);
      await get(`/posts/${followers.id}`).expect(404);
      await get(`/posts/${deleted.id}`).expect(410);

      const outbox = await get(`/users/${name}/outbox`).expect(200);
      expect(outbox.body.totalItems).toBe(1);
      const page = await get(pathOf(outbox.body.first)).expect(200);
      expect(page.body.orderedItems).toHaveLength(1);
      expect(page.body.orderedItems[0]).toMatchObject({
        type: 'Create',
        actor: `${base}/users/${name}`,
        object: { id: open.url, type: 'Note' },
      });
    });

    it('names the wall of a post on a group’s wall, and the group announces it', async () => {
      const owner = await registerUser(t);
      const slug = await createGroup(owner);
      const { id, url } = await post(owner, slug, 'In the group');

      const note = await Note.fromJsonLd(
        (await get(`/posts/${id}`).expect(200)).body,
      );
      expect(note.audienceId?.href).toBe(`${base}/groups/${slug}`);
      expect(note.ccIds.map(String)).toContain(`${base}/groups/${slug}`);

      const outbox = await get(`/groups/${slug}/outbox?cursor=`).expect(200);
      expect(outbox.body.orderedItems[0]).toMatchObject({
        type: 'Announce',
        actor: `${base}/groups/${slug}`,
        object: { id: url },
      });
    });
    it('quotes the post a share shares', async () => {
      const owner = await registerUser(t);
      const reader = await registerUser(t);
      const shared = await post(reader, 'me', 'Worth reading');
      const share = (
        await t
          .http()
          .post(`/api/v1/posts/${shared.id}/shares`)
          .set(owner.auth)
          .send({ content: 'Look' })
          .expect(201)
      ).body as { id: string };
      const quote = await Note.fromJsonLd(
        (await get(`/posts/${share.id}`).expect(200)).body,
      );
      expect(quote.quoteUrl?.href).toBe(shared.url);
      expect(quote.content?.toString()).toBe(
        `<p>Look</p><p class="quote-inline">RE: <a href="${shared.url}">${shared.url}</a></p>`,
      );
    });

    it('says a wordless share’s post is unavailable once it is deleted or hidden', async () => {
      const owner = await registerUser(t);
      const deletes = await registerUser(t);
      const hides = await registerUser(t);
      const share = async (id: string) =>
        (
          await t
            .http()
            .post(`/api/v1/posts/${id}/shares`)
            .set(owner.auth)
            .send({})
            .expect(201)
        ).body as { id: string };
      const gone = await post(deletes, 'me', 'Gone soon');
      const hidden = await post(hides, 'me', 'Hidden soon');
      const ofGone = await share(gone.id);
      const ofHidden = await share(hidden.id);
      await t
        .http()
        .delete(`/api/v1/posts/${gone.id}`)
        .set(deletes.auth)
        .expect(204);
      await hideProfile(hides);

      const config: ConfigService<Env, true> = t.app.get(ConfigService);
      const line = t.app
        .get(I18nService)
        .translate('federation.sharedPostUnavailable', {
          locale: config.get('DEFAULT_LOCALE', { infer: true }),
        });
      // The same line for both: nothing tells the hidden one's address.
      for (const { id } of [ofGone, ofHidden]) {
        const note = await Note.fromJsonLd(
          (await get(`/posts/${id}`).expect(200)).body,
        );
        expect(note.quoteUrl).toBeNull();
        expect(note.content?.toString()).toBe(`<p>${String(line)}</p>`);
      }
    });

    it('serves a post of photos alone as a Note with its picture and no words', async () => {
      const author = await registerUser(t);
      const photo = (
        await t
          .http()
          .post('/api/v1/media')
          .set(author.auth)
          .field('kind', 'post_image')
          .attach('file', await geotaggedJpeg(), 'photo.jpg')
          .expect(201)
      ).body as { id: string };
      const created = (
        await t
          .http()
          .post('/api/v1/walls/me/posts')
          .set(author.auth)
          .send({ mediaIds: [photo.id] })
          .expect(201)
      ).body as { id: string };
      const note = await Note.fromJsonLd(
        (await get(`/posts/${created.id}`).expect(200)).body,
      );
      expect(note.content?.toString() ?? '').toBe('');
      const attached: unknown[] = [];
      for await (const item of note.getAttachments()) attached.push(item);
      expect(attached).toHaveLength(1);
    });

    it('serves comments as Notes in reply to their post, where other servers see the post', async () => {
      const author = await registerUser(t);
      const reader = await registerUser(t);
      const hidden = await registerUser(t);
      const open = await post(author, 'me', 'Say something');
      const said = await comment(reader, open.id, 'Something');
      // The author's own comment doesn't count in their outbox either.
      await comment(author, open.id, 'Thanks');
      const gone = await comment(reader, open.id, 'Gone soon');
      await t
        .http()
        .delete(`/api/v1/posts/${gone.id}`)
        .set(reader.auth)
        .expect(204);
      const unseen = await comment(hidden, open.id, 'Not for other servers');
      await hideProfile(hidden);
      const forFriends = await post(author, 'me', 'Friends', 'followers');
      const underFriends = await comment(author, forFriends.id, 'Friends too');

      const note = await Note.fromJsonLd(
        (await get(`/posts/${said.id}`).expect(200)).body,
      );
      const readerUri = `${base}/users/${reader.account.username}`;
      expect(note.id?.href).toBe(`${base}/posts/${said.id}`);
      expect(note.attributionId?.href).toBe(readerUri);
      expect(note.replyTargetId?.href).toBe(open.url);
      expect(note.content?.toString()).toBe('<p>Something</p>');
      expect(note.toIds.map(String)).toEqual([
        'https://www.w3.org/ns/activitystreams#Public',
      ]);
      expect(note.ccIds.map(String)).toEqual([
        `${readerUri}/followers`,
        `${base}/users/${author.account.username}`,
      ]);
      expect(note.audienceId).toBeNull();

      await get(`/posts/${gone.id}`).expect(410);
      await get(`/posts/${unseen.id}`).expect(404);
      await get(`/posts/${underFriends.id}`).expect(404);
      // Outboxes hold posts; comments are read under them.
      for (const [person, count] of [
        [author, 1],
        [reader, 0],
      ] as const) {
        const outbox = await get(
          `/users/${person.account.username}/outbox`,
        ).expect(200);
        expect(outbox.body.totalItems).toBe(count);
      }
    });
  });

  describe('inbox', () => {
    const follow = (
      target: string,
      id = `${remote.origin}/follows/${Math.random()}`,
    ) => ({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id,
      type: 'Follow',
      actor: remote.actorId,
      object: target,
    });
    /** An activity of `type` by `from`'s actor (the remote server's unless given). */
    const activityOf = (type: string, object: unknown, from = remote) => ({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${from.origin}/${type.toLowerCase()}s/${Math.random()}`,
      type,
      actor: from.actorId,
      object,
    });
    const undoOf = (object: object | string) => activityOf('Undo', object);
    /** Resolves once the handler has run `times` times in all, and finished. */
    const handled = async (
      spy: { mock: { results: { value: unknown }[] } },
      times: number,
    ) => {
      await until(async () => spy.mock.results.length >= times);
      await Promise.all(
        spy.mock.results.slice(0, times).map((result) => result.value),
      );
    };
    const remoteHandle = () => `@remote@${new URL(remote.origin).host}`;
    const actorOf = (person: Person_) =>
      `${base}/users/${person.account.username}`;

    /** The remote server's actor, stored as a Follow or a lookup stores it. */
    const storeRemote = (server = remote) =>
      t.app.get(ActorsService).upsertRemote({
        type: 'person',
        uri: server.actorId,
        username: 'remote',
        domain: new URL(server.origin).host,
        inboxUrl: `${server.origin}/inbox`,
        sharedInboxUrl: `${server.origin}/inbox`,
        displayName: 'Remote Person',
        summary: null,
        iconUrl: null,
        imageUrl: null,
        publicKeyPem: null,
      });
    const actorIdOf = async (uri: string) =>
      (
        (await t.app
          .get(DataSource)
          .query(`SELECT id FROM actors WHERE uri = $1`, [uri])) as {
          id: string;
        }[]
      )[0].id;
    /**
     * A follow between `person` and the remote server's actor, written as
     * the friends API and a Follow sent there would leave it: `mine` is the
     * person's (with our Follow's id), `theirs` the remote actor's. Its uri.
     */
    const storeFollow = async (
      person: Person_,
      side: 'mine' | 'theirs',
      status: 'pending' | 'accepted',
      server = remote,
    ) => {
      const local = await actorIdOf(actorOf(person));
      const other = (await storeRemote(server)).id;
      const uri =
        side === 'mine'
          ? `${actorOf(person)}#follows/${newId()}`
          : `${server.origin}/follows/${Math.random()}`;
      const [follower, followed] =
        side === 'mine' ? [local, other] : [other, local];
      await t.app.get(DataSource).query(
        `INSERT INTO follows (id, follower_actor_id, followed_actor_id, status, uri)
         VALUES ($1, $2, $3, $4, $5)`,
        [newId(), follower, followed, status, uri],
      );
      return uri;
    };
    /** The follows between `person` and the remote server's actor. */
    const followsWith = async (person: Person_, server = remote) =>
      (await t.app.get(DataSource).query(
        `SELECT CASE WHEN f.follower_actor_id = l.id THEN 'mine' ELSE 'theirs' END AS side,
                f.id, f.status, f.uri
           FROM follows f
           JOIN actors l ON l.uri = $1
           JOIN actors r ON r.uri = $2
          WHERE (f.follower_actor_id = l.id AND f.followed_actor_id = r.id)
             OR (f.follower_actor_id = r.id AND f.followed_actor_id = l.id)
          ORDER BY side`,
        [actorOf(person), server.actorId],
      )) as { side: string; id: string; status: string; uri: string }[];

    const itemsOf = async (person: Person_, path: string) =>
      (await t.http().get(path).set(person.auth).expect(200)).body
        .items as Record<string, unknown>[];
    const notified = (person: Person_) =>
      itemsOf(person, '/api/v1/notifications');
    const incoming = (person: Person_) =>
      itemsOf(person, '/api/v1/friends/requests?direction=incoming');
    const friendsOf = (person: Person_) => itemsOf(person, '/api/v1/friends');

    afterEach(() => vi.restoreAllMocks());

    it('refuses an unsigned activity', async () => {
      const person = await registerUser(t);
      const path = `/users/${person.account.username}`;
      await t
        .http()
        .post(`${path}/inbox`)
        .set('Host', domain)
        .set('Content-Type', AP)
        .send(JSON.stringify(follow(`${base}${path}`)))
        .expect(401);
      await t
        .http()
        .post('/inbox')
        .set('Host', domain)
        .set('Content-Type', AP)
        .send(JSON.stringify(follow(`${base}${path}`)))
        .expect(401);
      expect(await followersCount(path)).toBe(0);
    });

    it('refuses a body over 1 MiB before reading it', async () => {
      await t
        .http()
        .post('/inbox')
        .set('Host', domain)
        .set('Content-Type', AP)
        .send('x'.repeat(1024 * 1024 + 1))
        .expect(413);
    });

    it('refuses an activity signed with a key that is not the actor’s', async () => {
      const person = await registerUser(t);
      const path = `/users/${person.account.username}`;
      const { privateKey } = await generateCryptoKeyPair('RSASSA-PKCS1-v1_5');
      expect(
        await deliver(`${path}/inbox`, follow(`${base}${path}`), {
          privateKey,
        }),
      ).toBe(401);
      expect(await followersCount(path)).toBe(0);
    });

    it('delivers public posts to a friend on another server, and an Undo of its Follow ends the friendship', async () => {
      const person = await registerUser(t);
      const path = `/users/${person.account.username}`;
      const actor = `${base}${path}`;
      // The person asked; the remote's Follow back makes them friends.
      const mine = await storeFollow(person, 'mine', 'pending');
      const activity = follow(actor);

      expect(await deliver(`${path}/inbox`, activity)).toBe(202);
      const accept = await remote.waitFor(
        (a) => a.type === 'Accept' && a.actor === actor,
      );
      expect(accept.object).toMatchObject({ id: activity.id, type: 'Follow' });
      await until(async () => (await followersCount(path)) === 1);
      const [row] = await t.app.get(DataSource).query(
        `SELECT a.domain, a.username, f.status FROM follows f
            JOIN actors a ON a.id = f.follower_actor_id
            JOIN actors l ON l.id = f.followed_actor_id
           WHERE l.uri = $1`,
        [actor],
      );
      expect(row).toEqual({
        domain: new URL(remote.origin).host,
        username: 'remote',
        status: 'accepted',
      });

      // Only public posts go out: the wall_only one first, then the public.
      await post(person, 'me', 'Not for other servers', 'wall_only');
      const open = await post(person, 'me', 'For everyone');
      const create = await remote.waitFor(
        (a) => a.type === 'Create' && a.actor === actor,
      );
      expect(create.object).toMatchObject({ id: open.url, type: 'Note' });
      expect(
        remote.received.filter((a) => a.type === 'Create' && a.actor === actor),
      ).toHaveLength(1);

      await t
        .http()
        .patch(`/api/v1/posts/${open.id}`)
        .set(person.auth)
        .send({ content: 'For everyone, edited' })
        .expect(200);
      const update = await remote.waitFor(
        (a) => a.type === 'Update' && a.actor === actor,
      );
      expect(update.object).toMatchObject({
        id: open.url,
        content: '<p>For everyone, edited</p>',
      });

      await t
        .http()
        .delete(`/api/v1/posts/${open.id}`)
        .set(person.auth)
        .expect(204);
      const deleted = await remote.waitFor(
        (a) => a.type === 'Delete' && a.actor === actor,
      );
      expect(deleted.object).toMatchObject({ id: open.url, type: 'Tombstone' });

      expect(await deliver(`${path}/inbox`, undoOf(activity))).toBe(202);
      await until(async () => (await followersCount(path)) === 0);
      // The person's follow ends with theirs, and the remote is told.
      expect(await followsWith(person)).toEqual([]);
      const undo = await remote.waitFor(
        (a) => a.type === 'Undo' && a.actor === actor,
      );
      expect(undo.object).toMatchObject({
        type: 'Follow',
        id: mine,
        actor,
        object: remote.actorId,
      });
      expect(await friendsOf(person)).toEqual([]);
    });

    describe('posts for friends', () => {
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

      /** A person befriended with the remote server's actor. */
      const befriended = async () => {
        const person = await registerUser(t);
        await storeFollow(person, 'mine', 'accepted');
        await storeFollow(person, 'theirs', 'accepted');
        return person;
      };

      it('delivers them to friends on other servers alone, and serves them to them alone', async () => {
        const person = await befriended();
        const actor = actorOf(person);
        const followers = `${actor}/followers`;
        // Another server only follows them, from before requests.
        const follower = await RemoteServer.start();
        try {
          await storeFollow(person, 'theirs', 'accepted', follower);
          const calls = sendCalls();
          const about = (type: string, url: string) =>
            remote.waitFor(
              (a) =>
                a.type === type &&
                a.actor === actor &&
                (a.object as Received | undefined)?.id === url,
            );

          const forFriends = await post(
            person,
            'me',
            'For friends',
            'followers',
          );
          const create = await about('Create', forFriends.url);
          expect(addressing(create)).toEqual({ to: [followers], cc: [] });
          expect(addressing(create.object as Received)).toEqual({
            to: [followers],
            cc: [],
          });

          // Fetched by the friend, signed; by nobody else. Neither answer
          // is for a shared cache to keep, nor is a 404 of a post that
          // isn't there, which would tell the two 404s apart.
          const path = pathOf(forFriends.url);
          const unsigned = await get(path).expect(404);
          expect(unsigned.headers['cache-control']).toBe('private');
          const missing = await get(`/posts/${newId()}`).expect(404);
          expect(missing.headers['cache-control']).toBe('private');
          expect((await signedGet(t, follower, path)).status).toBe(404);
          const fetched = await signedGet(t, remote, path);
          expect(fetched.status).toBe(200);
          expect(fetched.headers['cache-control']).toBe('private');
          const note = await Note.fromJsonLd(fetched.body);
          expect(note.toIds.map(String)).toEqual([followers]);
          expect(note.ccIds).toEqual([]);
          // Outboxes and counts keep to public posts.
          const outbox = await get(
            `/users/${person.account.username}/outbox`,
          ).expect(200);
          expect(outbox.body.totalItems).toBe(0);

          await t
            .http()
            .patch(`/api/v1/posts/${forFriends.id}`)
            .set(person.auth)
            .send({ content: 'For friends, edited' })
            .expect(200);
          const update = await about('Update', forFriends.url);
          expect(addressing(update)).toEqual({ to: [followers], cc: [] });
          await t
            .http()
            .delete(`/api/v1/posts/${forFriends.id}`)
            .set(person.auth)
            .expect(204);
          const deleted = await about('Delete', forFriends.url);
          expect(addressing(deleted)).toEqual({ to: [followers], cc: [] });
          await get(path).expect(404);
          expect((await signedGet(t, remote, path)).status).toBe(410);

          // Each to the friend alone, at its own inbox.
          const sent = calls().filter(([, , activity]) =>
            (activity as { id: URL }).id.href.startsWith(forFriends.url),
          );
          expect(sent).toHaveLength(3);
          for (const [, recipients, , options] of sent) {
            expect((recipients as { id: URL }[]).map((r) => r.id.href)).toEqual(
              [remote.actorId],
            );
            expect(options).toMatchObject({ preferSharedInbox: false });
          }
        } finally {
          await follower.stop();
        }
      });

      it('stops with the friendship', async () => {
        const person = await befriended();
        const kept = await post(person, 'me', 'For friends', 'followers');
        await remote.waitFor(
          (a) =>
            a.type === 'Create' &&
            (a.object as Received | undefined)?.id === kept.url,
        );
        await t
          .http()
          .delete(`/api/v1/friends/${remoteHandle()}`)
          .set(person.auth)
          .expect(204);

        expect((await signedGet(t, remote, pathOf(kept.url))).status).toBe(404);
        const calls = sendCalls();
        const delivered = vi.spyOn(t.app.get(FederationDelivery), 'created');
        const later = await post(person, 'me', 'After', 'followers');
        await handled(delivered, 1);
        expect(
          calls().filter(([, , activity]) =>
            (activity as { id: URL }).id.href.startsWith(later.url),
          ),
        ).toEqual([]);
      });

      it('takes one back, and what its author said under it, after they hide their profile', async () => {
        const person = await befriended();
        const actor = actorOf(person);
        const about = (type: string, url: string) =>
          remote.waitFor(
            (a) =>
              a.type === type &&
              a.actor === actor &&
              (a.object as Received | undefined)?.id === url,
          );
        const forFriends = await post(person, 'me', 'For friends', 'followers');
        await about('Create', forFriends.url);
        const said = await comment(person, forFriends.id, 'Under it');
        const saidUrl = `${base}/posts/${said.id}`;
        await about('Create', saidUrl);
        await hideProfile(person);

        await t
          .http()
          .delete(`/api/v1/posts/${said.id}`)
          .set(person.auth)
          .expect(204);
        await about('Delete', saidUrl);
        await t
          .http()
          .delete(`/api/v1/posts/${forFriends.id}`)
          .set(person.auth)
          .expect(204);
        await about('Delete', forFriends.url);
      });

      it('takes likes of them from friends alone', async () => {
        const person = await befriended();
        const stranger = await RemoteServer.start();
        try {
          const forFriends = await post(
            person,
            'me',
            'Like it, friends?',
            'followers',
          );
          const likes = async () =>
            (
              await t
                .http()
                .get(`/api/v1/posts/${forFriends.id}`)
                .set(person.auth)
                .expect(200)
            ).body.likes.count as number;
          const liked = vi.spyOn(t.app.get(InboxHandlers), 'like');

          expect(
            await deliver(
              '/inbox',
              activityOf('Like', forFriends.url, stranger),
              { from: stranger },
            ),
          ).toBe(202);
          await handled(liked, 1);
          expect(await likes()).toBe(0);

          expect(
            await deliver('/inbox', activityOf('Like', forFriends.url)),
          ).toBe(202);
          await handled(liked, 2);
          expect(await likes()).toBe(1);
        } finally {
          await stranger.stop();
        }
      });
    });

    it('ends a request only with an Undo of the Follow that made it', async () => {
      const person = await registerUser(t);
      const path = `/users/${person.account.username}`;
      const actor = `${base}${path}`;
      const follows = vi.spyOn(t.app.get(InboxHandlers), 'follow');
      const first = follow(actor);
      const second = follow(actor);
      expect(await deliver(`${path}/inbox`, first)).toBe(202);
      await handled(follows, 1);
      // Asking again (a server that lost track) keeps the one request, with
      // the newer Follow's id.
      expect(await deliver(`${path}/inbox`, second)).toBe(202);
      await handled(follows, 2);
      expect(await followsWith(person)).toMatchObject([
        { side: 'theirs', status: 'pending', uri: second.id },
      ]);

      // A late Undo of the first Follow leaves the second one standing.
      const remove = vi.spyOn(t.app.get(FollowsService), 'remove');
      expect(await deliver(`${path}/inbox`, undoOf(first))).toBe(202);
      await until(async () => remove.mock.results.length === 1);
      expect(await remove.mock.results[0].value).toBeNull();
      expect(await incoming(person)).toHaveLength(1);

      expect(await deliver(`${path}/inbox`, undoOf(second))).toBe(202);
      await until(async () => (await incoming(person)).length === 0);
    });

    it.each([
      ['no preferredUsername', undefined],
      ['a space in its preferredUsername', 'two words'],
    ])(
      'turns down a Follow from a person with %s, and stores nothing',
      async (_case, preferredUsername) => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const actor = `${base}${path}`;
        const nameless = `${remote.origin}/nameless-${Math.random()}`;
        const id = new URL(nameless).pathname;
        remote.serve(id, remote.personAt(id, { preferredUsername }));
        const asked = {
          ...follow(actor),
          actor: nameless,
        };
        const follows = vi.spyOn(t.app.get(InboxHandlers), 'follow');

        expect(
          await deliver(`${path}/inbox`, asked, {
            keyId: `${nameless}#main-key`,
          }),
        ).toBe(202);
        await handled(follows, 1);

        // Their server is told, so it does not wait for an answer.
        const reject = await remote.waitFor(
          (a) => a.type === 'Reject' && a.actor === actor,
        );
        expect(reject.object).toMatchObject({
          type: 'Follow',
          id: asked.id,
          actor: nameless,
          object: actor,
        });
        expect(
          await t.app
            .get(DataSource)
            .query(`SELECT id FROM actors WHERE uri = $1`, [nameless]),
        ).toEqual([]);
        expect(await incoming(person)).toEqual([]);
      },
    );

    it('takes follows of groups at the shared inbox', async () => {
      const owner = await registerUser(t);
      const slug = await createGroup(owner);
      const actor = `${base}/groups/${slug}`;
      expect(await deliver('/inbox', follow(actor))).toBe(202);
      await remote.waitFor((a) => a.type === 'Accept' && a.actor === actor);
      await until(async () => (await followersCount(`/groups/${slug}`)) === 1);

      // What is posted on its wall, the group announces to its followers.
      const { url } = await post(owner, slug, 'News from the group');
      const announce = await remote.waitFor(
        (a) => a.type === 'Announce' && a.actor === actor,
      );
      expect(announce.object).toMatchObject({ id: url, type: 'Note' });
    });

    describe('personas and the group as authors', () => {
      /** A group of `owner`'s with `member` in it, and a persona of the member's there. */
      const personaInGroup = async (owner: Person_, member: Person_) => {
        const slug = await createGroup(owner);
        await t
          .http()
          .post(`/api/v1/groups/${slug}/join`)
          .set(member.auth)
          .expect(200);
        const persona = (
          await t
            .http()
            .post(`/api/v1/groups/${slug}/personas`)
            .set(member.auth)
            .send({
              name: 'Торвальд',
              bio: 'Клірик',
              ownerVisibleTo: 'members',
            })
            .expect(201)
        ).body as { actor: { id: string; username: string } };
        return {
          slug,
          persona: persona.actor,
          uri: `${base}/personas/${persona.actor.username}`,
        };
      };
      const writeAs = async (
        by: Person_,
        slug: string,
        as: string,
        content: string,
      ) =>
        (
          await t
            .http()
            .post(`/api/v1/walls/${slug}/posts`)
            .set(by.auth)
            .send({ content, as })
            .expect(201)
        ).body as {
          id: string;
          url: string;
          author: { id: string };
          wall: { id: string };
        };
      const followGroup = async (slug: string) => {
        const actor = `${base}/groups/${slug}`;
        expect(await deliver('/inbox', follow(actor))).toBe(202);
        await remote.waitFor((a) => a.type === 'Accept' && a.actor === actor);
        return actor;
      };

      it('serves a persona as a Person that names nobody behind it, found by WebFinger', async () => {
        const owner = await registerUser(t);
        const sergii = await registerUser(t);
        const { persona, uri } = await personaInGroup(owner, sergii);

        const res = await get(`/personas/${persona.username}`).expect(200);
        expect(res.body).toMatchObject({
          id: uri,
          type: 'Person',
          preferredUsername: persona.username,
          name: 'Торвальд',
        });
        const text = JSON.stringify(res.body);
        expect(text).not.toContain(sergii.account.username);
        expect(text).not.toContain('/users/');

        const finger = await t
          .http()
          .get('/.well-known/webfinger')
          .query({ resource: `acct:${persona.username}@${domain}` })
          .expect(200);
        const self = (
          finger.body.links as { rel: string; href: string }[]
        ).find((link) => link.rel === 'self');
        expect(self?.href).toBe(uri);

        await get(`/personas/${persona.username}`, 'text/html')
          .expect(302)
          .expect('Location', `${t.origin}/persona/${persona.username}`);
      });

      it('has the group announce a persona’s post, in the persona’s name', async () => {
        const owner = await registerUser(t);
        const sergii = await registerUser(t);
        const { slug, persona, uri } = await personaInGroup(owner, sergii);
        const groupActor = await followGroup(slug);

        const { url } = await writeAs(
          sergii,
          slug,
          persona.id,
          'Скриня сама відчинилась',
        );
        const announce = await remote.waitFor(
          (a) =>
            a.type === 'Announce' &&
            a.actor === groupActor &&
            (a.object as { id?: string })?.id === url,
        );
        expect(announce.object).toMatchObject({ id: url, attributedTo: uri });
        expect(JSON.stringify(announce)).not.toContain(sergii.account.username);

        const note = (await get(pathOf(url)).expect(200)).body as Record<
          string,
          unknown
        >;
        expect(note.attributedTo).toBe(uri);
        expect(JSON.stringify(note)).not.toContain(sergii.account.username);
      });

      it('sends what the group writes once, as a Create of the group', async () => {
        const owner = await registerUser(t);
        const slug = await createGroup(owner);
        const groupActor = await followGroup(slug);
        const groupId = (
          await t
            .http()
            .post(`/api/v1/walls/${slug}/posts`)
            .set(owner.auth)
            .send({ content: 'Перший' })
            .expect(201)
        ).body.wall.id as string;

        const { url } = await writeAs(owner, slug, groupId, 'Сесія в неділю');
        const create = await remote.waitFor(
          (a) =>
            a.type === 'Create' &&
            a.actor === groupActor &&
            (a.object as { id?: string })?.id === url,
        );
        expect(create.object).toMatchObject({ attributedTo: groupActor });
        // Something posted later is announced; by then, this would have been too.
        const later = await post(owner, slug, 'Потім');
        await remote.waitFor(
          (a) =>
            a.type === 'Announce' &&
            (a.object as { id?: string })?.id === later.url,
        );
        expect(
          remote.received.filter(
            (a) =>
              a.type === 'Announce' &&
              (a.object as { id?: string })?.id === url,
          ),
        ).toEqual([]);
      });

      it('lists what the group wrote as its own Create in its outbox', async () => {
        const owner = await registerUser(t);
        const slug = await createGroup(owner);
        const groupId = (
          await t.http().get(`/api/v1/groups/${slug}`).expect(200)
        ).body.id as string;
        const { url } = await writeAs(owner, slug, groupId, 'Від групи');
        // Its audience is its group, as for any post on the group's wall.
        const note = await Note.fromJsonLd(
          (await get(pathOf(url)).expect(200)).body,
        );
        expect(note.audienceId?.href).toBe(`${base}/groups/${slug}`);
        const outbox = await get(`/groups/${slug}/outbox?cursor=`).expect(200);
        expect(outbox.body.orderedItems[0]).toMatchObject({
          type: 'Create',
          actor: `${base}/groups/${slug}`,
          object: { id: url, attributedTo: `${base}/groups/${slug}` },
        });
      });

      it('turns down a follow of a persona', async () => {
        const owner = await registerUser(t);
        const sergii = await registerUser(t);
        const { uri } = await personaInGroup(owner, sergii);
        const follows = vi.spyOn(t.app.get(InboxHandlers), 'follow');
        expect(await deliver('/inbox', follow(uri))).toBe(202);
        await handled(follows, 1);
        await remote.waitFor((a) => a.type === 'Reject' && a.actor === uri);
        follows.mockRestore();
      });

      it('keeps a deleted persona’s name, and sends the deletion of what goes with it', async () => {
        const owner = await registerUser(t);
        const sergii = await registerUser(t);
        const { slug, persona } = await personaInGroup(owner, sergii);
        const groupActor = await followGroup(slug);
        const { url } = await writeAs(sergii, slug, persona.id, 'Прощавайте');
        await remote.waitFor(
          (a) =>
            a.type === 'Announce' &&
            a.actor === groupActor &&
            (a.object as { id?: string })?.id === url,
        );

        await t
          .http()
          .delete(`/api/v1/personas/${persona.username}`)
          .set(sergii.auth)
          .expect(204);
        // Kept: what it wrote stays, under its name, here and elsewhere.
        const kept = await get(`/personas/${persona.username}`).expect(200);
        expect(kept.body.name).toBe('Торвальд');
        await get(pathOf(url)).expect(200);

        const other = await personaInGroup(owner, sergii);
        const followed = await followGroup(other.slug);
        const gone = await writeAs(
          sergii,
          other.slug,
          other.persona.id,
          'Усе піде',
        );
        await remote.waitFor(
          (a) =>
            a.type === 'Announce' &&
            a.actor === followed &&
            (a.object as { id?: string })?.id === gone.url,
        );
        await t
          .http()
          .delete(`/api/v1/personas/${other.persona.username}`)
          .query({ withPosts: true })
          .set(sergii.auth)
          .expect(204);
        const deletion = await remote.waitFor(
          (a) => a.type === 'Delete' && a.actor === other.uri,
        );
        expect(deletion.object).toMatchObject({ id: gone.url });
      });
    });

    it('drops a follow of a hidden person without an answer', async () => {
      const person = await registerUser(t);
      await hideProfile(person);
      const path = `/users/${person.account.username}`;
      const actor = `${base}${path}`;
      // Accepted for processing at either inbox (theirs stays, for what
      // ends what they started), then dropped.
      const follows = vi.spyOn(t.app.get(InboxHandlers), 'follow');
      expect(await deliver('/inbox', follow(actor))).toBe(202);
      expect(await deliver(`${path}/inbox`, follow(actor))).toBe(202);
      await handled(follows, 2);
      expect(await followsWith(person)).toEqual([]);
      // A group's Accept, asked for after, arrives alone.
      const owner = await registerUser(t);
      const other = `${base}/groups/${await createGroup(owner)}`;
      expect(await deliver('/inbox', follow(other))).toBe(202);
      await remote.waitFor((a) => a.type === 'Accept' && a.actor === other);
      // No Accept, nor a Reject.
      expect(remote.received.some((a) => a.actor === actor)).toBe(false);
    });

    describe('friend requests from other servers', () => {
      it('makes a Follow of a person a friend request, unanswered until they answer', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const actor = `${base}${path}`;
        const follows = vi.spyOn(t.app.get(InboxHandlers), 'follow');
        expect(
          await deliver(`${path}/inbox`, {
            ...follow(actor),
            content:
              '<p>Hi, it&apos;s <b>me</b>!</p><p>See <a href="https://x.example/">x.example</a></p><script>alert(1)</script>',
          }),
        ).toBe(202);
        await handled(follows, 1);

        expect(await incoming(person)).toMatchObject([
          {
            actor: { handle: remoteHandle(), displayName: 'Remote Person' },
            friendship: 'incoming',
            message: "Hi, it's me!\n\nSee x.example",
          },
        ]);
        await until(async () => (await notified(person)).length === 1);
        expect(await notified(person)).toMatchObject([
          { type: 'friend_request' },
        ]);
        // A request is no follow yet.
        expect(await followersCount(path)).toBe(0);

        // Not answered: a group's Accept, asked for after, arrives alone.
        const owner = await registerUser(t);
        const slug = await createGroup(owner);
        const group = `${base}/groups/${slug}`;
        expect(await deliver('/inbox', follow(group))).toBe(202);
        await remote.waitFor((a) => a.type === 'Accept' && a.actor === group);
        expect(remote.received.some((a) => a.actor === actor)).toBe(false);

        // Other servers read that a person answers follows; a group doesn't.
        expect(
          (await get(path).expect(200)).body.manuallyApprovesFollowers,
        ).toBe(true);
        expect(
          (await get(`/groups/${slug}`).expect(200)).body
            .manuallyApprovesFollowers,
        ).toBe(false);
      });

      it('takes the same Follow twice as one request, told once', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const actor = `${base}${path}`;
        const handlers = t.app.get(InboxHandlers);
        const follows = vi.spyOn(handlers, 'follow');
        const activity = follow(actor);
        expect(await deliver(`${path}/inbox`, activity)).toBe(202);
        await handled(follows, 1);
        expect(await deliver('/inbox', activity)).toBe(202);
        // Whether Fedify passes it on again or not, it is done once the
        // handler has run for this marker, delivered after it.
        const marker = vi.spyOn(handlers, 'like');
        expect(
          await deliver(
            '/inbox',
            activityOf('Like', `${base}/posts/${newId()}`),
          ),
        ).toBe(202);
        await handled(marker, 1);
        await Promise.all(follows.mock.results.map((result) => result.value));

        expect(await incoming(person)).toHaveLength(1);
        await until(async () => (await notified(person)).length === 1);
        expect(await notified(person)).toMatchObject([
          { type: 'friend_request' },
        ]);
      });

      it('takes a request back with an Undo of its Follow', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const activity = follow(`${base}${path}`);
        expect(await deliver(`${path}/inbox`, activity)).toBe(202);
        await until(async () => (await incoming(person)).length === 1);
        await until(async () => (await notified(person)).length === 1);

        expect(await deliver(`${path}/inbox`, undoOf(activity))).toBe(202);
        await until(async () => (await incoming(person)).length === 0);
        await until(async () => (await notified(person)).length === 0);
        expect(await followsWith(person)).toEqual([]);
      });

      it('befriends someone who accepts a request and follows back', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const actor = `${base}${path}`;
        const mine = await storeFollow(person, 'mine', 'pending');
        const accepts = vi.spyOn(t.app.get(InboxHandlers), 'accept');
        expect(
          await deliver(
            `${path}/inbox`,
            activityOf('Accept', {
              id: mine,
              type: 'Follow',
              actor,
              object: remote.actorId,
            }),
          ),
        ).toBe(202);
        await handled(accepts, 1);
        expect(await followsWith(person)).toMatchObject([
          { side: 'mine', status: 'accepted', uri: mine },
        ]);
        // Following them isn't being friends yet.
        expect(await friendsOf(person)).toEqual([]);

        const back = follow(actor);
        expect(await deliver(`${path}/inbox`, back)).toBe(202);
        const accept = await remote.waitFor(
          (a) => a.type === 'Accept' && a.actor === actor,
        );
        expect(accept.id).toMatch(`${actor}#accepts/`);
        expect(accept.object).toMatchObject({
          type: 'Follow',
          id: back.id,
          actor: remote.actorId,
          object: actor,
        });
        expect(await friendsOf(person)).toMatchObject([
          { actor: { handle: remoteHandle() }, friendship: 'friends' },
        ]);
        expect(await followsWith(person)).toMatchObject([
          { side: 'mine', status: 'accepted', uri: mine },
          { side: 'theirs', status: 'accepted', uri: back.id },
        ]);
        await until(async () => (await notified(person)).length === 1);
        expect(await notified(person)).toMatchObject([
          { type: 'friend_accepted' },
        ]);
      });

      it('befriends someone who follows back before accepting, and the Accept changes nothing', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const actor = `${base}${path}`;
        const mine = await storeFollow(person, 'mine', 'pending');
        const back = follow(actor);
        expect(await deliver(`${path}/inbox`, back)).toBe(202);
        await remote.waitFor(
          (a) =>
            a.type === 'Accept' &&
            a.actor === actor &&
            (a.object as { id?: string }).id === back.id,
        );
        expect(await friendsOf(person)).toHaveLength(1);
        await until(async () => (await notified(person)).length === 1);
        const friends = await followsWith(person);

        const accepts = vi.spyOn(t.app.get(InboxHandlers), 'accept');
        expect(await deliver(`${path}/inbox`, activityOf('Accept', mine))).toBe(
          202,
        );
        await handled(accepts, 1);
        expect(await followsWith(person)).toEqual(friends);
        expect(await notified(person)).toMatchObject([
          { type: 'friend_accepted' },
        ]);
      });

      it('answers a Follow from a follower from before requests, as it did', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const actor = `${base}${path}`;
        await storeFollow(person, 'theirs', 'accepted');
        const again = follow(actor);
        expect(await deliver(`${path}/inbox`, again)).toBe(202);
        const accept = await remote.waitFor(
          (a) => a.type === 'Accept' && a.actor === actor,
        );
        expect(accept.object).toMatchObject({ id: again.id });
        expect(await followsWith(person)).toMatchObject([
          { side: 'theirs', status: 'accepted', uri: again.id },
        ]);
        expect(await incoming(person)).toEqual([]);
        expect(await notified(person)).toEqual([]);
      });

      it('ignores an Accept of someone else’s follow, or from someone else', async () => {
        const other = await RemoteServer.start();
        try {
          const person = await registerUser(t);
          const path = `/users/${person.account.username}`;
          const toRemote = await storeFollow(person, 'mine', 'pending');
          const toOther = await storeFollow(person, 'mine', 'pending', other);
          const accepts = vi.spyOn(t.app.get(InboxHandlers), 'accept');
          // Each accepts the request the person sent to the other one.
          expect(
            await deliver(
              `${path}/inbox`,
              activityOf('Accept', toRemote, other),
              { from: other },
            ),
          ).toBe(202);
          expect(
            await deliver(`${path}/inbox`, activityOf('Accept', toOther)),
          ).toBe(202);
          await handled(accepts, 2);
          expect(await followsWith(person)).toMatchObject([
            { side: 'mine', status: 'pending', uri: toRemote },
          ]);
          expect(await followsWith(person, other)).toMatchObject([
            { side: 'mine', status: 'pending', uri: toOther },
          ]);
        } finally {
          await other.stop();
        }
      });

      it('drops a request the other server turns down', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const mine = await storeFollow(person, 'mine', 'pending');
        const rejects = vi.spyOn(t.app.get(InboxHandlers), 'reject');
        expect(await deliver(`${path}/inbox`, activityOf('Reject', mine))).toBe(
          202,
        );
        await handled(rejects, 1);
        expect(await followsWith(person)).toEqual([]);
      });

      it('ends a friendship the other server rejects, and tells it its own follow is gone', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const actor = `${base}${path}`;
        const mine = await storeFollow(person, 'mine', 'pending');
        const back = follow(actor);
        expect(await deliver(`${path}/inbox`, back)).toBe(202);
        await until(async () => (await friendsOf(person)).length === 1);

        expect(
          await deliver(
            `${path}/inbox`,
            activityOf('Reject', {
              id: mine,
              type: 'Follow',
              actor,
              object: remote.actorId,
            }),
          ),
        ).toBe(202);
        const reject = await remote.waitFor(
          (a) => a.type === 'Reject' && a.actor === actor,
        );
        expect(reject.id).toMatch(`${actor}#rejects/`);
        expect(reject.object).toMatchObject({
          type: 'Follow',
          id: back.id,
          actor: remote.actorId,
          object: actor,
        });
        expect(await followsWith(person)).toEqual([]);
        expect(await friendsOf(person)).toEqual([]);
      });
    });

    it('takes likes of public posts, and their Undo', async () => {
      const person = await registerUser(t);
      const path = `/users/${person.account.username}`;
      const open = await post(person, 'me', 'Like it?');
      const like = {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${remote.origin}/likes/${Math.random()}`,
        type: 'Like',
        actor: remote.actorId,
        object: open.url,
      };
      const likes = async () =>
        (
          await t
            .http()
            .get(`/api/v1/posts/${open.id}`)
            .set(person.auth)
            .expect(200)
        ).body.likes.count as number;

      expect(await deliver(`${path}/inbox`, like)).toBe(202);
      await until(async () => (await likes()) === 1);
      // The author is told, once, of a like from another server.
      const told = async () =>
        (
          await t
            .http()
            .get('/api/v1/notifications')
            .set(person.auth)
            .expect(200)
        ).body.items as { type: string }[];
      await until(async () => (await told()).length === 1);
      expect(await told()).toMatchObject([{ type: 'like' }]);
      // A second delivery of the same Like changes nothing.
      expect(await deliver('/inbox', like)).toBe(202);

      expect(
        await deliver(`${path}/inbox`, {
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: `${remote.origin}/undo/${Math.random()}`,
          type: 'Undo',
          actor: remote.actorId,
          object: like,
        }),
      ).toBe(202);
      await until(async () => (await likes()) === 0);
      await until(async () => (await told()).length === 0);
    });

    it('takes likes of comments, and their Undo', async () => {
      const author = await registerUser(t);
      const person = await registerUser(t);
      const open = await post(author, 'me', 'Comments welcome');
      const said = await comment(person, open.id, 'Like this one');
      const like = activityOf('Like', `${base}/posts/${said.id}`);
      const likes = async () =>
        (
          await t
            .http()
            .get(`/api/v1/posts/${open.id}/comments`)
            .set(person.auth)
            .expect(200)
        ).body.items[0].likes.count as number;
      const told = async () =>
        (await notified(person)) as {
          type: string;
          post: { id: string } | null;
          comment: { id: string } | null;
        }[];

      expect(await deliver('/inbox', like)).toBe(202);
      await until(async () => (await likes()) === 1);
      // Its author is told of a like of the comment, within its post.
      await until(async () => (await told()).length === 1);
      expect(await told()).toMatchObject([
        { type: 'like', post: { id: open.id }, comment: { id: said.id } },
      ]);

      expect(await deliver('/inbox', undoOf(like))).toBe(202);
      await until(async () => (await likes()) === 0);
      await until(async () => (await told()).length === 0);
    });

    describe('Likes and Undos out of order', () => {
      const likeOf = (object: string) => ({
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${remote.origin}/likes/${Math.random()}`,
        type: 'Like',
        actor: remote.actorId,
        object,
      });
      /** The like stored for the post, by anyone: its Like's id. */
      const stored = async (postId: string) =>
        (
          (await t.app
            .get(DataSource)
            .query(`SELECT uri FROM post_likes WHERE post_id = $1`, [
              postId,
            ])) as { uri: string }[]
        ).map((row) => row.uri);

      it('takes a like back only with an Undo of the Like it keeps', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const open = await post(person, 'me', 'Like it again?');
        const first = likeOf(open.url);
        const second = likeOf(open.url);
        const handlers = t.app.get(InboxHandlers);
        const likes = vi.spyOn(handlers, 'like');
        const undo = vi.spyOn(handlers, 'undo');

        // The newer Like arrives first; the older one, then, only changes
        // which Like's id the one like keeps.
        expect(await deliver(`${path}/inbox`, second)).toBe(202);
        await handled(likes, 1);
        expect(await deliver(`${path}/inbox`, first)).toBe(202);
        await handled(likes, 2);
        expect(await stored(open.id)).toEqual([first.id]);

        // A late Undo of the Like it replaced leaves the like standing.
        expect(await deliver(`${path}/inbox`, undoOf(second))).toBe(202);
        await handled(undo, 1);
        expect(await stored(open.id)).toEqual([first.id]);

        // An Undo of the Like it keeps takes it back.
        expect(await deliver(`${path}/inbox`, undoOf(first))).toBe(202);
        await handled(undo, 2);
        expect(await stored(open.id)).toEqual([]);
      });

      it('takes a like back after its post is hidden from other servers', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const open = await post(person, 'me', 'Soon for signed-in people');
        const like = likeOf(open.url);
        expect(await deliver(`${path}/inbox`, like)).toBe(202);
        await until(async () => (await stored(open.id)).length === 1);

        // Their inbox stays for what ends what was started, as the shared
        // one does.
        await hideProfile(person);
        expect(await deliver(`${path}/inbox`, undoOf(like))).toBe(202);
        await until(async () => (await stored(open.id)).length === 0);
      });

      it('tries an Undo again while its Like can’t be fetched, and drops one whose Like is gone', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const open = await post(person, 'me', 'Fetched later');
        const like = likeOf(open.url);
        const undo = vi.spyOn(t.app.get(InboxHandlers), 'undo');
        expect(await deliver(`${path}/inbox`, like)).toBe(202);
        await until(async () => (await stored(open.id)).length === 1);

        // The Undo names its Like by id; that server fails for a while (each
        // fetch knocks twice, signed one way then the other), then answers.
        remote.serve(new URL(like.id).pathname, 503, 503, like);
        expect(await deliver(`${path}/inbox`, undoOf(like.id))).toBe(202);
        await until(async () => undo.mock.results.length === 1);
        await expect(undo.mock.results[0].value).rejects.toThrow('503');
        // Fedify tries it again after a second or two, at its queue's next poll.
        await until(async () => (await stored(open.id)).length === 0);

        // A Like that isn't there anymore leaves nothing to undo or retry.
        const gone = likeOf(open.url);
        expect(await deliver(`${path}/inbox`, undoOf(gone.id))).toBe(202);
        await until(async () => undo.mock.results.length === 3);
        await undo.mock.results[2].value;
      }, 20_000);

      it('lets an Undo win over its Like still being processed', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const open = await post(person, 'me', 'Changed my mind');
        const like = likeOf(open.url);
        const handlers = t.app.get(InboxHandlers);
        const likes = vi.spyOn(handlers, 'like');
        const undo = vi.spyOn(handlers, 'undo');
        const actors = t.app.get(ActorsService);
        const upsert = actors.upsertRemote.bind(actors);
        // While the Like has fetched who sent it, the Undo comes and goes.
        vi.spyOn(actors, 'upsertRemote').mockImplementationOnce(
          async (input) => {
            expect(await deliver(`${path}/inbox`, undoOf(like))).toBe(202);
            await handled(undo, 1);
            return upsert(input);
          },
        );

        expect(await deliver(`${path}/inbox`, like)).toBe(202);
        await handled(likes, 1);
        expect(await stored(open.id)).toEqual([]);
      });

      it('drops a Like whose post is deleted while it is processed', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const open = await post(person, 'me', 'Deleted soon');
        const likes = vi.spyOn(t.app.get(InboxHandlers), 'like');
        const actors = t.app.get(ActorsService);
        const upsert = actors.upsertRemote.bind(actors);
        vi.spyOn(actors, 'upsertRemote').mockImplementationOnce(
          async (input) => {
            await t
              .http()
              .delete(`/api/v1/posts/${open.id}`)
              .set(person.auth)
              .expect(204);
            return upsert(input);
          },
        );

        expect(await deliver(`${path}/inbox`, likeOf(open.url))).toBe(202);
        await handled(likes, 1);
        expect(await stored(open.id)).toEqual([]);
      });

      it('forgets Undos of Likes after a day', async () => {
        const db = t.app.get(DataSource);
        const old = `${remote.origin}/likes/${Math.random()}`;
        const recent = `${remote.origin}/likes/${Math.random()}`;
        await db.query(
          `INSERT INTO undone_likes (uri, actor_uri, created_at)
           VALUES ($1, $3, now() - interval '25 hours'), ($2, $3, now())`,
          [old, recent, remote.actorId],
        );
        expect(await t.app.get(UndoneLikesCleanup).run()).toBe(1);
        const left = (await db.query(
          `SELECT uri FROM undone_likes WHERE uri IN ($1, $2)`,
          [old, recent],
        )) as { uri: string }[];
        expect(left).toEqual([{ uri: recent }]);
      });
    });

    it('logs and drops other activities', async () => {
      const person = await registerUser(t);
      const path = `/users/${person.account.username}`;
      expect(
        await deliver(`${path}/inbox`, {
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: `${remote.origin}/likes/${Math.random()}`,
          type: 'Like',
          actor: remote.actorId,
          object: `${base}/posts/00000000-0000-7000-8000-000000000000`,
        }),
      ).toBe(202);
    });
  });

  describe('NodeInfo', () => {
    it('describes the server with counts and no one’s data', async () => {
      const discovery = await t
        .http()
        .get('/.well-known/nodeinfo')
        .set('Host', domain)
        .expect(200);
      const link = (discovery.body.links as { href: string }[])[0];
      expect(link.href).toBe(`${base}/nodeinfo/2.1`);

      const info = await t
        .http()
        .get('/nodeinfo/2.1')
        .set('Host', domain)
        .expect(200);
      expect(info.body).toMatchObject({
        version: '2.1',
        software: { name: 'pletyvo', version: expect.any(String) },
        protocols: ['activitypub'],
        openRegistrations: true,
        usage: {
          users: { total: expect.any(Number) },
          localPosts: expect.any(Number),
        },
        // Other Pletyvo servers read it before inviting people here to a group.
        metadata: {
          pletyvo: { groupMembers: 3, profiles: 1, groupChats: 1 },
        },
      });
    });
  });
});
