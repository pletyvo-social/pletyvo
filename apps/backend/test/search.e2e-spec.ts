import type { RemoteActorInput } from '../src/actors/actors.service.js';
import { ActorsService } from '../src/actors/actors.service.js';
import { ActivityLog } from '../src/common/activity-log.js';
import { RemoteActorLookup } from '../src/federation/remote-actor-lookup.js';
import { InstanceUrls } from '../src/instance/instance-urls.js';
import {
  createTestApp,
  newAccount,
  registerUser,
  type TestApp,
} from './support/app.js';
import { RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

const remoteActor = (
  name: string,
  host = 'remote.example',
): RemoteActorInput => ({
  type: 'person',
  uri: `https://${host}/users/${name}`,
  username: name,
  domain: host,
  inboxUrl: `https://${host}/users/${name}/inbox`,
  sharedInboxUrl: `https://${host}/inbox`,
  displayName: 'Мирослава з громади',
  summary: null,
  iconUrl: null,
  imageUrl: null,
  publicKeyPem: null,
});

describe('Search (e2e)', () => {
  let t: TestApp;
  let olena: Person;
  let ivan: Person;
  let stranger: Person;

  beforeAll(async () => {
    t = await createTestApp();
    olena = await registerUser(t, newAccount('olena'));
    ivan = await registerUser(t, newAccount('ivan'));
    stranger = await registerUser(t, newAccount('stranger'));
    await t
      .http()
      .patch('/api/v1/profiles/me')
      .set(ivan.auth)
      .send({ displayName: 'Іван Кіноман' })
      .expect(200);
  });

  afterAll(async () => {
    await t.app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => t.http();
  const people = (by: Person, q: string, extra: Record<string, unknown> = {}) =>
    http()
      .get('/api/v1/search/people')
      .query({ q, ...extra })
      .set(by.auth);
  const posts = (by: Person, q: string) =>
    http().get('/api/v1/search/posts').query({ q }).set(by.auth);
  const address = (by: Person, value: string) =>
    http().get('/api/v1/search/address').query({ address: value }).set(by.auth);
  const names = (res: { body: { items: { actor: { username: string } }[] } }) =>
    res.body.items.map((item) => item.actor.username);

  describe('people', () => {
    it('finds people by part of the username or display name, case ignored', async () => {
      expect(names(await people(olena, 'IVAN').expect(200))).toEqual([
        ivan.account.username,
      ]);
      const byName = await people(olena, 'кіноман').expect(200);
      expect(byName.body.items).toEqual([
        expect.objectContaining({
          actor: expect.objectContaining({ displayName: 'Іван Кіноман' }),
          friendship: 'none',
          local: true,
          self: false,
        }),
      ]);
      // People type the @ of a handle.
      expect(names(await people(olena, '@ivan').expect(200))).toEqual([
        ivan.account.username,
      ]);
    });

    it('says where the user stands with each, and which is them', async () => {
      await http()
        .post('/api/v1/friends/requests')
        .set(olena.auth)
        .send({ address: ivan.account.username })
        .expect(200);
      const seen = await people(ivan, olena.account.username).expect(200);
      expect(seen.body.items[0]).toMatchObject({ friendship: 'incoming' });
      const self = await people(olena, olena.account.username).expect(200);
      expect(self.body.items[0]).toMatchObject({ self: true });
    });

    it('treats wildcards as text', async () => {
      expect((await people(olena, '%').expect(200)).body.items).toEqual([]);
      expect((await people(olena, '_').expect(200)).body.items).toEqual(
        expect.arrayContaining([expect.anything()]),
      );
    });

    it('includes known people of other servers, not groups', async () => {
      await t.app.get(ActorsService).upsertRemote(remoteActor('myroslava'));
      const found = await people(olena, 'myroslava').expect(200);
      expect(found.body.items).toEqual([
        expect.objectContaining({
          actor: expect.objectContaining({
            handle: '@myroslava@remote.example',
          }),
          local: false,
        }),
      ]);
      await t.app
        .get(ActorsService)
        .upsertRemote({ ...remoteActor('kinoklub'), type: 'group' });
      expect((await people(olena, 'kinoklub').expect(200)).body.items).toEqual(
        [],
      );
    });

    it('pages, newest accounts first', async () => {
      const first = await people(olena, 'n', { limit: 1 }).expect(200);
      expect(first.body.items).toHaveLength(1);
      expect(first.body.nextCursor).toEqual(expect.any(String));
      const second = await people(olena, 'n', {
        limit: 1,
        cursor: first.body.nextCursor as string,
      }).expect(200);
      expect(names(second)).not.toEqual(names(first));
    });

    it('needs a sign-in and some text', async () => {
      await http()
        .get('/api/v1/search/people')
        .query({ q: 'ivan' })
        .expect(401);
      await people(olena, '   ').expect(400);
    });
  });

  describe('posts', () => {
    it('finds the posts the user may read', async () => {
      await http()
        .post(`/api/v1/walls/${ivan.account.username}/posts`)
        .set(ivan.auth)
        .send({ content: 'Кіноклуб у четвер о сьомій' })
        .expect(201);
      await http()
        .post(`/api/v1/walls/${ivan.account.username}/posts`)
        .set(ivan.auth)
        .send({ content: 'Кіноклуб: таємний список', visibility: 'followers' })
        .expect(201);

      const byStranger = await posts(stranger, 'КІНОКЛУБ').expect(200);
      expect(
        byStranger.body.items.map((p: { text: string }) => p.text),
      ).toEqual(['Кіноклуб у четвер о сьомій']);
      const byAuthor = await posts(ivan, 'кіноклуб').expect(200);
      expect(byAuthor.body.items).toHaveLength(2);
      expect((await posts(olena, 'нічого такого').expect(200)).body).toEqual({
        items: [],
        nextCursor: null,
      });
    });

    it('leaves out comments: they are read under their post', async () => {
      const created = await http()
        .post(`/api/v1/walls/${ivan.account.username}/posts`)
        .set(ivan.auth)
        .send({ content: 'Толока в суботу' })
        .expect(201);
      await http()
        .post(`/api/v1/posts/${created.body.id as string}/comments`)
        .set(ivan.auth)
        .send({ content: 'Толока: беріть рукавиці' })
        .expect(201);
      for (const by of [stranger, ivan]) {
        const found = await posts(by, 'толока').expect(200);
        expect(found.body.items.map((p: { id: string }) => p.id)).toEqual([
          created.body.id,
        ]);
      }
    });

    it('leaves out posts meant to stay on their wall', async () => {
      await http()
        .post(`/api/v1/walls/${ivan.account.username}/posts`)
        .set(ivan.auth)
        .send({ content: 'Ярмарок лише тут', visibility: 'wall_only' })
        .expect(201);
      await http()
        .post(`/api/v1/walls/${ivan.account.username}/posts`)
        .set(ivan.auth)
        .send({ content: 'Ярмарок для всіх' })
        .expect(201);
      // Not even for their author: search is not their wall.
      for (const by of [stranger, ivan]) {
        const found = await posts(by, 'ярмарок').expect(200);
        expect(found.body.items.map((p: { text: string }) => p.text)).toEqual([
          'Ярмарок для всіх',
        ]);
      }
    });
  });

  describe('address', () => {
    it('finds someone here, by handle with or without the @', async () => {
      const handle = t.app.get(InstanceUrls).handle(ivan.account.username);
      const lookup = vi.spyOn(t.app.get(RemoteActorLookup), 'lookup');
      const found = await address(olena, handle.toUpperCase()).expect(200);
      expect(found.body).toMatchObject({
        actor: { username: ivan.account.username, handle },
        local: true,
        self: false,
      });
      await address(olena, handle.slice(1)).expect(200);
      expect(lookup).not.toHaveBeenCalled();

      const self = t.app.get(InstanceUrls).handle(olena.account.username);
      expect((await address(olena, self).expect(200)).body.self).toBe(true);
    });

    it('says when nobody here has the name', async () => {
      const res = await address(
        olena,
        `@nobody_here@${t.app.get(InstanceUrls).domain}`,
      ).expect(404);
      expect(res.body.errorCode).toBe('ACTOR_NOT_FOUND');
    });

    it('asks the other server, and keeps who it found', async () => {
      const record = vi.spyOn(t.app.get(ActivityLog), 'record');
      const lookup = vi
        .spyOn(t.app.get(RemoteActorLookup), 'lookup')
        .mockResolvedValue({ status: 'found', actor: remoteActor('olenka') });
      const res = await address(olena, '@Olenka@Remote.Example').expect(200);
      expect(lookup).toHaveBeenCalledWith('Olenka', 'remote.example');
      expect(res.body).toMatchObject({
        actor: { handle: '@olenka@remote.example' },
        friendship: 'none',
        local: false,
        self: false,
      });
      expect(record).toHaveBeenCalledWith('federation.actor_looked_up', {
        userId: expect.any(String),
        actorId: expect.any(String),
        targetActorId: res.body.actor.id,
      });
      // Now known, so it is found by name too.
      expect(names(await people(olena, 'olenka').expect(200))).toEqual([
        'olenka',
      ]);
    });

    it('tells a server with no such person from one that is silent', async () => {
      vi.spyOn(t.app.get(RemoteActorLookup), 'lookup').mockResolvedValueOnce({
        status: 'not_found',
      });
      expect(
        (await address(olena, '@ghost@remote.example').expect(404)).body
          .errorCode,
      ).toBe('ACTOR_NOT_FOUND');

      vi.spyOn(t.app.get(RemoteActorLookup), 'lookup').mockResolvedValueOnce({
        status: 'unreachable',
      });
      const silent = await address(olena, '@ghost@silent.example').expect(502);
      expect(silent.body.errorCode).toBe('SERVER_UNREACHABLE');
    });

    it('finds someone on a server that speaks only http, when development allows it', async () => {
      const remote = await RemoteServer.start();
      try {
        const host = new URL(remote.origin).host;
        const res = await address(olena, `@remote@${host}`).expect(200);
        expect(res.body).toMatchObject({
          actor: { handle: `@remote@${host}` },
          local: false,
        });
      } finally {
        await remote.stop();
      }
    });

    it('falls back to who is already known when their server is silent', async () => {
      await t.app.get(ActorsService).upsertRemote(remoteActor('taras'));
      vi.spyOn(t.app.get(RemoteActorLookup), 'lookup').mockResolvedValue({
        status: 'unreachable',
      });
      const res = await address(olena, '@taras@remote.example').expect(200);
      expect(res.body.actor.handle).toBe('@taras@remote.example');
    });

    it('does not show who their server says is gone', async () => {
      await t.app.get(ActorsService).upsertRemote(remoteActor('bohdan'));
      vi.spyOn(t.app.get(RemoteActorLookup), 'lookup').mockResolvedValue({
        status: 'not_found',
      });
      const res = await address(olena, '@bohdan@remote.example').expect(404);
      expect(res.body.errorCode).toBe('ACTOR_NOT_FOUND');
    });

    it('refuses what isn’t an address, with a message', async () => {
      const lookup = vi.spyOn(t.app.get(RemoteActorLookup), 'lookup');
      for (const value of ['olena', 'olena@', '@a@b@c', 'x@exa mple.org']) {
        const res = await address(olena, value).expect(400);
        expect(res.body.errorCode).toBe('VALIDATION_FAILED');
      }
      expect(lookup).not.toHaveBeenCalled();
    });
  });
});
