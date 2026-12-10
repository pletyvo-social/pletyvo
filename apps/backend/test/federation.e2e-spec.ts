import { ConfigService } from '@nestjs/config';
import { Group, Note, Person } from '@fedify/vocab';
import type { Env } from '../src/config/env.schema.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';

type Person_ = Awaited<ReturnType<typeof registerUser>>;

const AP = 'application/activity+json';

let groups = 0;
const newSlug = () => {
  groups += 1;
  return `fed_group_${process.pid}_${groups}`.slice(0, 30);
};

describe('Federation (e2e)', () => {
  let t: TestApp;
  let base: string;
  let domain: string;

  beforeAll(async () => {
    t = await createTestApp();
    const config: ConfigService<Env, true> = t.app.get(ConfigService);
    base = config.get('INSTANCE_URL', { infer: true });
    domain = config.get('INSTANCE_DOMAIN', { infer: true });
  });

  afterAll(async () => {
    await t.app.close();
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
