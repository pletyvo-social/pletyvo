import { ConfigService } from '@nestjs/config';
import { I18nService } from '@nestjs/i18n';
import { generateCryptoKeyPair } from '@fedify/fedify';
import { Group, Note, Person } from '@fedify/vocab';
import { DataSource } from 'typeorm';
import { ActorsService } from '../src/actors/actors.service.js';
import type { Env } from '../src/config/env.schema.js';
import { InboxHandlers } from '../src/federation/inbox.handlers.js';
import { UndoneLikesCleanup } from '../src/federation/undone-likes.cleanup.js';
import { FollowsService } from '../src/follows/follows.service.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { RemoteServer } from './support/remote-server.js';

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

  const hideProfile = (person: Person_) =>
    t
      .http()
      .patch('/api/v1/profiles/me/settings')
      .set(person.auth)
      .send({ profileVisibility: 'signed_in' })
      .expect(200);

  /** POSTs a signed activity to an inbox of the app. */
  const deliver = async (
    path: string,
    activity: object,
    privateKey?: CryptoKey,
  ) => {
    const { headers, body } = await remote.sign(
      `${base}${path}`,
      activity,
      privateKey,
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

    it('shows nothing of a person whose profile is for signed-in people only', async () => {
      const person = await registerUser(t);
      const name = person.account.username;
      const { id } = await post(person, 'me', 'Before hiding');
      await hideProfile(person);

      await t
        .http()
        .get('/.well-known/webfinger')
        .query({ resource: `acct:${name}@${domain}` })
        .expect(404);
      await get(`/users/${name}`).expect(404);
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
        await deliver(`${path}/inbox`, follow(`${base}${path}`), privateKey),
      ).toBe(401);
      expect(await followersCount(path)).toBe(0);
    });

    it('accepts a Follow, delivers public posts, and ends it with an Undo', async () => {
      const person = await registerUser(t);
      const path = `/users/${person.account.username}`;
      const actor = `${base}${path}`;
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

      expect(
        await deliver(`${path}/inbox`, {
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: `${remote.origin}/undo/${Math.random()}`,
          type: 'Undo',
          actor: remote.actorId,
          object: activity,
        }),
      ).toBe(202);
      await until(async () => (await followersCount(path)) === 0);
    });

    it('ends a follow only with an Undo of the Follow that made it', async () => {
      const person = await registerUser(t);
      const path = `/users/${person.account.username}`;
      const actor = `${base}${path}`;
      const undo = (object: object) => ({
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${remote.origin}/undo/${Math.random()}`,
        type: 'Undo',
        actor: remote.actorId,
        object,
      });
      const accepted = (activity: { id: string }) =>
        remote.waitFor(
          (a) =>
            a.type === 'Accept' &&
            a.actor === actor &&
            (a.object as { id?: string }).id === activity.id,
        );
      const first = follow(actor);
      const second = follow(actor);
      expect(await deliver(`${path}/inbox`, first)).toBe(202);
      await accepted(first);
      expect(await deliver(`${path}/inbox`, second)).toBe(202);
      await accepted(second);

      // A late Undo of the first Follow leaves the second one standing.
      const remove = vi.spyOn(t.app.get(FollowsService), 'remove');
      expect(await deliver(`${path}/inbox`, undo(first))).toBe(202);
      await until(async () => remove.mock.results.length === 1);
      expect(await remove.mock.results[0].value).toBe(false);
      expect(await followersCount(path)).toBe(1);

      expect(await deliver(`${path}/inbox`, undo(second))).toBe(202);
      await until(async () => (await followersCount(path)) === 0);
      remove.mockRestore();
    });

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

    it('drops a follow of a hidden person without an answer', async () => {
      const person = await registerUser(t);
      await hideProfile(person);
      const actor = `${base}/users/${person.account.username}`;
      // Accepted for processing at the shared inbox, then dropped.
      expect(await deliver('/inbox', follow(actor))).toBe(202);
      const visible = await registerUser(t);
      const other = `${base}/users/${visible.account.username}`;
      expect(await deliver('/inbox', follow(other))).toBe(202);
      await remote.waitFor((a) => a.type === 'Accept' && a.actor === other);
      expect(
        remote.received.some((a) => a.type === 'Accept' && a.actor === actor),
      ).toBe(false);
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

    describe('Likes and Undos out of order', () => {
      const likeOf = (object: string) => ({
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${remote.origin}/likes/${Math.random()}`,
        type: 'Like',
        actor: remote.actorId,
        object,
      });
      const undoOf = (like: object | string) => ({
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${remote.origin}/undo/${Math.random()}`,
        type: 'Undo',
        actor: remote.actorId,
        object: like,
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
      /** Resolves once the handler has run `times` times in all, and finished. */
      const handled = async (
        spy: { mock: { results: { value: unknown }[] } },
        times: number,
      ) => {
        await until(async () => spy.mock.results.length >= times);
        await spy.mock.results[times - 1].value;
      };

      afterEach(() => vi.restoreAllMocks());

      it('takes a like back with an Undo of any of its Likes', async () => {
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

        // An Undo of the newer one takes the like back all the same.
        expect(await deliver(`${path}/inbox`, undoOf(second))).toBe(202);
        await handled(undo, 1);
        expect(await stored(open.id)).toEqual([]);
      });

      it('takes a like back after its post is hidden from other servers', async () => {
        const person = await registerUser(t);
        const path = `/users/${person.account.username}`;
        const open = await post(person, 'me', 'Soon for signed-in people');
        const like = likeOf(open.url);
        expect(await deliver(`${path}/inbox`, like)).toBe(202);
        await until(async () => (await stored(open.id)).length === 1);

        // Its inbox is gone with the profile; the shared one is still there.
        await hideProfile(person);
        expect(await deliver('/inbox', undoOf(like))).toBe(202);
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
      });
    });
  });
});
