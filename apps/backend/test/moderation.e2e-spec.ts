import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer } from '@nestjs/core';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DataSource } from 'typeorm';
import { PasswordHasher, TokenService } from '@nestjs/authentication';
import { RefreshCookie } from '../src/auth/refresh-cookie.js';
import { AdminGuard } from '../src/moderation/admin.guard.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { ProfilesService } from '../src/profiles/profiles.service.js';
import {
  createTestApp,
  newAccount,
  refreshCookieFrom,
  registerUser,
  type TestApp,
} from './support/app.js';
import { EventReader } from './support/event-reader.js';
import { geotaggedJpeg } from './support/images.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

const DAY = 24 * 60 * 60 * 1000;

describe('Moderation (e2e)', () => {
  let t: TestApp;
  let db: DataSource;
  let base: string;
  const readers: EventReader[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    db = t.app.get(DataSource);
    await t.app.listen(0, '127.0.0.1');
    const { port } = (
      t.app.getHttpServer() as unknown as Server
    ).address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await Promise.all(readers.map((reader) => reader.close()));
    await t.app.close();
  });

  const signIn = (account: { email: string; password: string }) =>
    t
      .http()
      .post('/api/v1/auth/login')
      .set('Origin', t.origin)
      .set('Accept-Language', 'en')
      .send({ email: account.email, password: account.password });

  /** Makes the person behind `username` an administrator, as an operator would. */
  async function makeAdmin(username: string) {
    await db.query(
      `UPDATE users SET role = 'admin'
       WHERE actor_id = (SELECT id FROM actors WHERE domain IS NULL AND username = $1)`,
      [username],
    );
  }

  /** Blocks the person behind `username` straight in the database. */
  async function blockInDb(username: string, until: Date, reason: string) {
    await db.query(
      `UPDATE users SET blocked_until = $2, block_reason = $3
       WHERE actor_id = (SELECT id FROM actors WHERE domain IS NULL AND username = $1)`,
      [username, until, reason],
    );
  }

  describe('a blocked account', () => {
    it('is refused at sign-in with the block and its reason', async () => {
      const olena = await registerUser(t, newAccount('blocked'));
      const until = new Date(t.clock.now() + DAY);
      await blockInDb(olena.account.username, until, 'Spam in comments');

      const res = await signIn(olena.account).expect(403);

      expect(res.body.errorCode).toBe('ACCOUNT_BLOCKED');
      expect(res.body.block).toEqual({
        until: until.toISOString(),
        reason: 'Spam in comments',
      });
    });

    it('gets INVALID_CREDENTIALS and no block for a wrong password', async () => {
      const olena = await registerUser(t, newAccount('blocked'));
      await blockInDb(
        olena.account.username,
        new Date(t.clock.now() + DAY),
        'Spam in comments',
      );

      const res = await signIn({ ...olena.account, password: 'wrong-password-1' }).expect(401);

      expect(res.body.errorCode).toBe('INVALID_CREDENTIALS');
      expect(res.body.block).toBeUndefined();
    });

    it('loses an access token issued before the block at once', async () => {
      const olena = await registerUser(t, newAccount('blocked'));
      await t.http().get('/api/v1/profiles/me').set(olena.auth).expect(200);
      await blockInDb(
        olena.account.username,
        new Date(t.clock.now() + DAY),
        'Spam in comments',
      );

      await t.http().get('/api/v1/profiles/me').set(olena.auth).expect(401);
    });

    it('signs in again once the block has ended', async () => {
      const olena = await registerUser(t, newAccount('blocked'));
      await blockInDb(
        olena.account.username,
        new Date(t.clock.now() + DAY),
        'Spam in comments',
      );
      await signIn(olena.account).expect(403);

      t.clock.advance(DAY + 1000);

      await signIn(olena.account).expect(200);
    });
  });

  it('refuses a banned account with ACCOUNT_DISABLED', async () => {
    const olena = await registerUser(t, newAccount('banned'));
    await db.query(
      `UPDATE users SET disabled_at = now()
       WHERE actor_id = (SELECT id FROM actors WHERE domain IS NULL AND username = $1)`,
      [olena.account.username],
    );

    const res = await signIn(olena.account).expect(403);

    expect(res.body.errorCode).toBe('ACCOUNT_DISABLED');
    expect(res.body.message).toBe('This account is banned on this server.');
  });

  it('puts AdminGuard on every route under /admin, and nowhere else', () => {
    const controllers = [...t.app.get(ModulesContainer).values()].flatMap(
      (module) =>
        [...module.controllers.values()].map(
          (wrapper) => wrapper.metatype as abstract new () => object,
        ),
    );
    const guardsOf = (target: object) =>
      (Reflect.getMetadata(GUARDS_METADATA, target) ?? []) as unknown[];
    /** A controller's or a handler's own path, without its slashes. */
    const pathOf = (target: object) =>
      String(Reflect.getMetadata(PATH_METADATA, target) ?? '').replace(/^\/+|\/+$/g, '');
    const underAdmin = (path: string) => /^admin(\/|$)/.test(path);
    let adminRoutes = 0;

    for (const controller of controllers) {
      const guarded = guardsOf(controller).includes(AdminGuard);
      const proto = controller.prototype as Record<string, unknown>;
      const handlers = Object.getOwnPropertyNames(proto).flatMap((name) => {
        const handler = proto[name];
        return name !== 'constructor' && typeof handler === 'function' ? [{ name, handler }] : [];
      });
      for (const { name, handler } of handlers) {
        // On the controller only, where a route added later can't miss it.
        expect(guardsOf(handler), `${controller.name}.${name}`).not.toContain(AdminGuard);
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue;
        // The route's whole path: `admin/x` on a controller of no prefix is under /admin too.
        const route = [pathOf(controller), pathOf(handler)].filter(Boolean).join('/');
        if (underAdmin(route)) adminRoutes++;
        expect(guarded, `${controller.name}.${name}: ${route}`).toBe(underAdmin(route));
      }
    }
    expect(adminRoutes).toBeGreaterThan(0);
  });

  it("tells administrators so in their own profile, and nobody else's", async () => {
    const admin = await registerUser(t, newAccount('admin'));
    const other = await registerUser(t, newAccount('person'));
    const own = () => t.http().get('/api/v1/profiles/me').set(admin.auth);

    expect((await own().expect(200)).body.admin).toBe(false);
    await makeAdmin(admin.account.username);
    expect((await own().expect(200)).body.admin).toBe(true);

    const seen = await t
      .http()
      .get(`/api/v1/profiles/${admin.account.username}`)
      .set(other.auth)
      .expect(200);
    expect(seen.body).not.toHaveProperty('admin');
  });

  describe('the admin routes', () => {
    /** An administrator and a person of the server to act on. */
    async function adminAndOlena() {
      const admin = await registerUser(t, newAccount('admin'));
      await makeAdmin(admin.account.username);
      const olena = await registerUser(t, newAccount('olena'));
      return { admin, olena, name: olena.account.username };
    }

    const as = (person: Person) => ({
      get: (path: string) =>
        t.http().get(`/api/v1/admin${path}`).set(person.auth).set('Accept-Language', 'en'),
      put: (path: string, body?: object) =>
        t.http().put(`/api/v1/admin${path}`).set(person.auth).set('Accept-Language', 'en').send(body),
      delete: (path: string) =>
        t.http().delete(`/api/v1/admin${path}`).set(person.auth).set('Accept-Language', 'en'),
    });

    const inADay = () => new Date(t.clock.now() + DAY).toISOString();
    const actionsOn = (username: string) =>
      db.query<{ action: string; reason: string | null; ends_at: Date | null; moderator: string | null }[]>(
        `SELECT a.action, a.reason, a.ends_at, m.username AS moderator
         FROM moderation_actions a
         JOIN actors t ON t.id = a.target_actor_id
         LEFT JOIN actors m ON m.id = a.moderator_actor_id
         WHERE t.username = $1 AND t.domain IS NULL
         ORDER BY a.id`,
        [username],
      );

    const routes = (name: string): [string, string, object?][] => [
      ['get', '/users'],
      ['put', `/users/${name}/block`, { until: inADay(), reason: 'Spam' }],
      ['delete', `/users/${name}/block`],
      ['put', `/users/${name}/ban`],
      ['delete', `/users/${name}/ban`],
      ['put', `/users/${name}/verified`],
      ['delete', `/users/${name}/verified`],
    ];

    it('answer a guest 401 and someone who is not an administrator 403 ADMIN_ONLY', async () => {
      const { olena, name } = await adminAndOlena();
      for (const [method, path, body] of routes(name)) {
        await t
          .http()
          [method as 'get'](`/api/v1/admin${path}`)
          .send(body)
          .expect(401);
        const res = await (as(olena)[method as 'put'])(path, body).expect(403);
        expect(res.body.errorCode, `${method} ${path}`).toBe('ADMIN_ONLY');
      }
    });

    it('block: answers the person, logs it, ends their sign-ins and their stream', async () => {
      const { admin, olena, name } = await adminAndOlena();
      const stream = await EventReader.open(base, olena.access);
      readers.push(stream);
      const until = inADay();

      const res = await as(admin)
        .put(`/users/${name}/block`, { until, reason: '  Spam in comments ' })
        .expect(200);

      expect(res.body).toMatchObject({
        actor: { username: name },
        role: 'user',
        blockedUntil: until,
        blockReason: 'Spam in comments',
        banned: false,
      });
      expect(await actionsOn(name)).toEqual([
        {
          action: 'block',
          reason: 'Spam in comments',
          ends_at: new Date(until),
          moderator: admin.account.username,
        },
      ]);
      await t
        .http()
        .post('/api/v1/auth/refresh')
        .set('Origin', t.origin)
        .set('Cookie', `${t.app.get(RefreshCookie).name}=${olena.refresh}`)
        .expect(401);
      await stream.end(4000);
    });

    it('block again: changes the end and the reason, and logs it again', async () => {
      const { admin, name } = await adminAndOlena();
      await as(admin).put(`/users/${name}/block`, { until: inADay(), reason: 'Spam' }).expect(200);
      const later = new Date(t.clock.now() + 3 * DAY).toISOString();

      const res = await as(admin)
        .put(`/users/${name}/block`, { until: later, reason: 'Spam, again' })
        .expect(200);

      expect(res.body).toMatchObject({ blockedUntil: later, blockReason: 'Spam, again' });
      expect((await actionsOn(name)).map((a) => a.action)).toEqual(['block', 'block']);
    });

    const refresh = (token: string) =>
      t
        .http()
        .post('/api/v1/auth/refresh')
        .set('Origin', t.origin)
        .set('Cookie', `${t.app.get(RefreshCookie).name}=${token}`);
    const me = (accessToken: string) =>
      t.http().get('/api/v1/profiles/me').set('Authorization', `Bearer ${accessToken}`);

    it('lift: the sign-ins a block ended stay ended, access tokens included', async () => {
      const { admin, olena, name } = await adminAndOlena();
      await as(admin).put(`/users/${name}/block`, { until: inADay(), reason: 'Spam' }).expect(200);

      await as(admin).delete(`/users/${name}/block`).expect(200);

      await me(olena.access).expect(401);
      await refresh(olena.refresh).expect(401);
      const again = await signIn(olena.account).expect(200);
      await me(again.body.accessToken).expect(200);
    });

    it('ban: sign-ins stay ended though revoking them failed, and repeating it ends the streams', async () => {
      const { admin, olena, name } = await adminAndOlena();
      const stream = await EventReader.open(base, olena.access);
      readers.push(stream);
      vi.spyOn(t.app.get(TokenService), 'revokeAll').mockRejectedValueOnce(
        new Error('the database went away'),
      );
      vi.spyOn(t.app.get(NotificationsService), 'endStreams').mockRejectedValueOnce(
        new Error('Redis went away'),
      );

      await as(admin).put(`/users/${name}/ban`).expect(500);
      await as(admin).put(`/users/${name}/ban`).expect(200);

      await stream.end(4000);
      expect((await actionsOn(name)).map((a) => a.action)).toEqual(['ban']);
      await as(admin).delete(`/users/${name}/ban`).expect(200);
      await refresh(olena.refresh).expect(401);
      await me(olena.access).expect(401);
    });

    it('sign-in: a block made while the password is checked refuses it', async () => {
      const { admin, olena, name } = await adminAndOlena();
      const hasher = t.app.get(PasswordHasher);
      const verify = hasher.verify.bind(hasher);
      vi.spyOn(hasher, 'verify').mockImplementationOnce(async (...args) => {
        const valid = await verify(...args);
        await as(admin).put(`/users/${name}/block`, { until: inADay(), reason: 'Spam' }).expect(200);
        return valid;
      });

      const res = await signIn(olena.account).expect(403);

      expect(res.body.errorCode).toBe('ACCOUNT_BLOCKED');
    });

    it('sign-in: tokens issued as a block lands stay refused once it is lifted', async () => {
      const { admin, olena, name } = await adminAndOlena();
      const tokens = t.app.get(TokenService);
      const issue = tokens.issue.bind(tokens);
      vi.spyOn(tokens, 'issue').mockImplementationOnce(async (...args) => {
        await as(admin).put(`/users/${name}/block`, { until: inADay(), reason: 'Spam' }).expect(200);
        return issue(...args);
      });
      const res = await signIn(olena.account).expect(200);
      const lateRefresh = refreshCookieFrom(t.app, res)!;

      await as(admin).delete(`/users/${name}/block`).expect(200);

      await me(res.body.accessToken).expect(401);
      await refresh(lateRefresh).expect(401);
    });

    /** Holds the person's account row locked, as another moderation would, until released. */
    async function holdAccount(username: string) {
      const runner = db.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      await runner.query(
        `SELECT 1 FROM users
         WHERE actor_id = (SELECT id FROM actors WHERE domain IS NULL AND username = $1)
         FOR UPDATE`,
        [username],
      );
      return {
        /** Waits until `count` requests wait for the lock. */
        waiting: (count: number) =>
          vi.waitFor(async () => {
            const [{ n }] = await db.query<{ n: number }[]>(
              `SELECT count(*)::int AS n FROM pg_stat_activity
               WHERE datname = current_database() AND wait_event_type = 'Lock'`,
            );
            expect(n).toBe(count);
          }),
        release: async () => {
          await runner.commitTransaction();
          await runner.release();
        },
      };
    }

    it('block: checks the end against the time once the account is locked', async () => {
      const { admin, name } = await adminAndOlena();
      const lock = await holdAccount(name);
      const until = new Date(t.clock.now() + 1000).toISOString();
      const blocking = as(admin).put(`/users/${name}/block`, { until, reason: 'Spam' }).then((res) => res);
      await lock.waiting(1);

      t.clock.advance(2000);
      await lock.release();

      expect((await blocking).status).toBe(400);
      expect(await actionsOn(name)).toEqual([]);
    });

    it('verify: two at once log one verification', async () => {
      const { admin, name } = await adminAndOlena();
      const lock = await holdAccount(name);
      const verifying = Promise.all(
        [1, 2].map(() => as(admin).put(`/users/${name}/verified`).then((res) => res.status)),
      );
      await lock.waiting(2);

      await lock.release();

      expect(await verifying).toEqual([200, 200]);
      expect((await actionsOn(name)).map((a) => a.action)).toEqual(['verify']);
    });

    it('list: shows a block that ends while it lists under Blocked, with its end', async () => {
      const { admin, name } = await adminAndOlena();
      const until = new Date(t.clock.now() + 1000).toISOString();
      await as(admin).put(`/users/${name}/block`, { until, reason: 'Spam' }).expect(200);
      const profiles = t.app.get(ProfilesService);
      const summaries = profiles.summaries.bind(profiles);
      vi.spyOn(profiles, 'summaries').mockImplementationOnce(async (...args) => {
        t.clock.advance(2000);
        return summaries(...args);
      });

      const res = await as(admin).get(`/users?filter=blocked&q=${name}`).expect(200);

      expect(res.body.items).toMatchObject([{ blockedUntil: until, blockReason: 'Spam' }]);
    });

    it('unblock: lifting a block that has ended logs nothing', async () => {
      const { admin, name } = await adminAndOlena();
      const until = new Date(t.clock.now() + 1000).toISOString();
      await as(admin).put(`/users/${name}/block`, { until, reason: 'Spam' }).expect(200);
      t.clock.advance(2000);

      const res = await as(admin).delete(`/users/${name}/block`).expect(200);

      expect(res.body).toMatchObject({ blockedUntil: null, blockReason: null });
      expect((await actionsOn(name)).map((a) => a.action)).toEqual(['block']);
    });

    it('ban: others still end a friendship or turn down a request, but start none', async () => {
      const { admin, olena, name } = await adminAndOlena();
      const ivan = await registerUser(t, newAccount('ivan'));
      const taras = await registerUser(t, newAccount('taras'));
      const friends = (path: string, by: Person) => t.http().post(`/api/v1/friends${path}`).set(by.auth);
      await friends('/requests', olena).send({ address: ivan.account.username }).expect(200);
      await friends(`/requests/${name}/accept`, ivan).expect(200);
      await friends('/requests', olena).send({ address: taras.account.username }).expect(200);
      await as(admin).put(`/users/${name}/ban`).expect(200);

      await friends('/requests', taras).send({ address: name }).expect(404);
      await friends(`/requests/${name}/accept`, taras).expect(404);
      await t.http().delete(`/api/v1/friends/requests/${name}`).set(taras.auth).expect(204);
      await t.http().delete(`/api/v1/friends/${name}`).set(ivan.auth).expect(204);
    });

    it('shows administrators the mark a banned person keeps, though others no longer see it', async () => {
      const { admin, name } = await adminAndOlena();

      const verified = await as(admin).put(`/users/${name}/verified`).expect(200);
      expect(verified.body.verified).toBe(true);
      const banned = await as(admin).put(`/users/${name}/ban`).expect(200);
      expect(banned.body).toMatchObject({ banned: true, verified: true, actor: { verified: false } });

      const list = await as(admin).get(`/users?filter=verified&q=${name}`).expect(200);
      expect(list.body.items).toMatchObject([{ banned: true, verified: true }]);
    });

    it('block: keeps the line breaks of the reason, as the person reads it', async () => {
      const { admin, name } = await adminAndOlena();

      const res = await as(admin)
        .put(`/users/${name}/block`, {
          until: inADay(),
          reason: '  Spam in comments.\r\n\r\n\r\nRead the rules.  ',
        })
        .expect(200);

      expect(res.body.blockReason).toBe('Spam in comments.\n\nRead the rules.');
    });

    it('unblock: the person signs in again; lifting an ended block logs nothing', async () => {
      const { admin, olena, name } = await adminAndOlena();
      await as(admin).put(`/users/${name}/block`, { until: inADay(), reason: 'Spam' }).expect(200);

      const res = await as(admin).delete(`/users/${name}/block`).expect(200);

      expect(res.body).toMatchObject({ blockedUntil: null, blockReason: null });
      await signIn(olena.account).expect(200);
      await as(admin).delete(`/users/${name}/block`).expect(200);
      expect((await actionsOn(name)).map((a) => a.action)).toEqual(['block', 'unblock']);
    });

    it.each([
      ['an end in the past', () => ({ until: new Date(t.clock.now() - 1000).toISOString(), reason: 'Spam' })],
      ['an end over 365 days ahead', () => ({ until: new Date(t.clock.now() + 366 * DAY).toISOString(), reason: 'Spam' })],
      ['an empty reason', () => ({ until: inADay(), reason: '   ' })],
      ['a reason of 501 characters', () => ({ until: inADay(), reason: 'x'.repeat(501) })],
    ])('block: refuses %s', async (_, body) => {
      const { admin, name } = await adminAndOlena();
      const res = await as(admin).put(`/users/${name}/block`, body()).expect(400);
      expect(res.body.errorCode).toBe('VALIDATION_FAILED');
      expect(await actionsOn(name)).toEqual([]);
    });

    it('ban: the person is refused at sign-in, a block goes, and lifting it lets them in', async () => {
      const { admin, olena, name } = await adminAndOlena();
      await as(admin).put(`/users/${name}/block`, { until: inADay(), reason: 'Spam' }).expect(200);

      const banned = await as(admin).put(`/users/${name}/ban`).expect(200);

      expect(banned.body).toMatchObject({ banned: true, blockedUntil: null, blockReason: null });
      expect((await signIn(olena.account).expect(403)).body.errorCode).toBe('ACCOUNT_DISABLED');
      const blocking = await as(admin)
        .put(`/users/${name}/block`, { until: inADay(), reason: 'Spam' })
        .expect(409);
      expect(blocking.body.errorCode).toBe('USER_BANNED');

      const unbanned = await as(admin).delete(`/users/${name}/ban`).expect(200);
      expect(unbanned.body.banned).toBe(false);
      await signIn(olena.account).expect(200);
      expect((await actionsOn(name)).map((a) => a.action)).toEqual(['block', 'ban', 'unban']);
    });

    it('verify and unverify: the mark follows, and repeating logs nothing', async () => {
      const { admin, name } = await adminAndOlena();

      expect((await as(admin).put(`/users/${name}/verified`).expect(200)).body.verified).toBe(true);
      await as(admin).put(`/users/${name}/verified`).expect(200);
      const profile = await t.http().get(`/api/v1/profiles/${name}`).set(admin.auth).expect(200);
      expect(profile.body.verified).toBe(true);
      expect((await as(admin).delete(`/users/${name}/verified`).expect(200)).body.verified).toBe(false);

      expect((await actionsOn(name)).map((a) => a.action)).toEqual(['verify', 'unverify']);
    });

    it('refuse to act on an administrator, oneself included', async () => {
      const { admin } = await adminAndOlena();
      const other = await registerUser(t, newAccount('admin'));
      await makeAdmin(other.account.username);

      for (const name of [admin.account.username, other.account.username]) {
        for (const [method, path, body] of [
          ['put', `/users/${name}/block`, { until: inADay(), reason: 'Spam' }],
          ['put', `/users/${name}/ban`],
          ['delete', `/users/${name}/verified`],
        ] as [string, string, object?][]) {
          const res = await (as(admin)[method as 'put'])(path, body).expect(403);
          expect(res.body.errorCode, `${method} ${path}`).toBe('TARGET_IS_ADMIN');
        }
      }
    });

    it('answer USER_NOT_FOUND for an unknown name and for a group', async () => {
      const { admin } = await adminAndOlena();
      const slug = `mod_group_${process.pid}`.slice(0, 30);
      await t
        .http()
        .post('/api/v1/groups')
        .set(admin.auth)
        .send({ name: 'Moderated group', slug })
        .expect(201);

      for (const name of ['nobody_here_at_all', slug]) {
        const res = await as(admin).put(`/users/${name}/ban`).expect(404);
        expect(res.body.errorCode).toBe('USER_NOT_FOUND');
      }
    });

    it('list people by state and name, page by page, with no email', async () => {
      const { admin, name, olena } = await adminAndOlena();
      await t
        .http()
        .patch('/api/v1/profiles/me')
        .set(olena.auth)
        .send({ displayName: 'Олена Модерована' })
        .expect(200);
      await as(admin).put(`/users/${name}/block`, { until: inADay(), reason: 'Spam' }).expect(200);

      const blocked = await as(admin).get('/users?filter=blocked').expect(200);
      expect(blocked.body.items.map((u: { actor: { username: string } }) => u.actor.username)).toContain(name);
      expect(blocked.body.items.every((u: { blockedUntil: string | null }) => u.blockedUntil)).toBe(true);

      const admins = await as(admin).get('/users?filter=admins').expect(200);
      expect(admins.body.items.every((u: { role: string }) => u.role === 'admin')).toBe(true);

      const byName = await as(admin).get(`/users?q=${encodeURIComponent('модерована')}`).expect(200);
      expect(byName.body.items.map((u: { actor: { username: string } }) => u.actor.username)).toEqual([name]);

      const first = await as(admin).get('/users?limit=1').expect(200);
      expect(first.body.items).toHaveLength(1);
      expect(first.body.nextCursor).toEqual(expect.any(String));
      const second = await as(admin).get(`/users?limit=1&cursor=${first.body.nextCursor}`).expect(200);
      expect(second.body.items[0].actor.username).not.toBe(first.body.items[0].actor.username);

      const everyone = await as(admin).get('/users?limit=50').expect(200);
      expect(JSON.stringify(everyone.body)).not.toContain('@example.com');
    });

    it("ban: the person's own wall leaves feeds, post search and shares, until the unban", async () => {
      const { admin, olena, name } = await adminAndOlena();
      const ivan = await registerUser(t, newAccount('ivan'));
      const get = (path: string) => t.http().get(`/api/v1${path}`).set(ivan.auth).expect(200);
      await t.http().post('/api/v1/friends/requests').set(olena.auth).send({ address: ivan.account.username }).expect(200);
      await t.http().post(`/api/v1/friends/requests/${name}/accept`).set(ivan.auth).expect(200);
      const post = await t.http().post('/api/v1/walls/me/posts').set(olena.auth).send({ content: 'Olena reads Zabuzhko' }).expect(201);
      const share = await t.http().post(`/api/v1/posts/${post.body.id}/shares`).set(ivan.auth).send({}).expect(201);
      const shown = async () => {
        const [feed, found] = await Promise.all([get('/feed'), get('/search/posts?q=Zabuzhko')]);
        const ids = (page: { body: { items: { id: string }[] } }) => page.body.items.map((item) => item.id);
        const shared = feed.body.items.find((item: { id: string }) => item.id === share.body.id);
        return { feed: ids(feed).includes(post.body.id), search: ids(found).includes(post.body.id), share: shared.share.post !== null };
      };
      expect(await shown()).toEqual({ feed: true, search: true, share: true });

      await as(admin).put(`/users/${name}/ban`).expect(200);
      expect(await shown()).toEqual({ feed: false, search: false, share: false });

      await as(admin).delete(`/users/${name}/ban`).expect(200);
      expect(await shown()).toEqual({ feed: true, search: true, share: true });
    });

    it('ban: shows the notice only to those who could see the profile', async () => {
      const { admin, olena, name } = await adminAndOlena();
      await t
        .http()
        .patch('/api/v1/profiles/me/settings')
        .set(olena.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);

      await as(admin).put(`/users/${name}/ban`).expect(200);

      await t.http().get(`/api/v1/profiles/${name}`).expect(404);
      const seen = await t.http().get(`/api/v1/profiles/${name}`).set(admin.auth).expect(200);
      expect(seen.body.banned).toBe(true);
    });

    it("ban: replaces the person's profile with a notice and their avatar everywhere", async () => {
      const { admin, olena, name } = await adminAndOlena();
      const media = await t
        .http()
        .post('/api/v1/media')
        .set(olena.auth)
        .field('kind', 'avatar')
        .attach('file', await geotaggedJpeg(800, 800), 'me.jpg')
        .expect(201);
      await t
        .http()
        .patch('/api/v1/profiles/me')
        .set(olena.auth)
        .send({ avatarMediaId: media.body.id, displayName: 'Olena' })
        .expect(200);
      await t
        .http()
        .post('/api/v1/walls/me/posts')
        .set(olena.auth)
        .send({ content: 'My own post' })
        .expect(201);
      const post = await t
        .http()
        .post('/api/v1/walls/me/posts')
        .set(admin.auth)
        .send({ content: 'Rules of the server' })
        .expect(201);
      await t
        .http()
        .post(`/api/v1/posts/${post.body.id}/comments`)
        .set(olena.auth)
        .send({ content: 'Spam spam spam' })
        .expect(201);
      const commentAuthor = async () => {
        const res = await t
          .http()
          .get(`/api/v1/posts/${post.body.id}/comments`)
          .set(admin.auth)
          .expect(200);
        return res.body.items[0].author;
      };
      expect((await commentAuthor()).avatar).not.toBeNull();

      await as(admin).put(`/users/${name}/ban`).expect(200);

      const profile = await t.http().get(`/api/v1/profiles/${name}`).set(admin.auth).expect(200);
      expect(profile.body).toMatchObject({
        username: name,
        displayName: 'Olena',
        banned: true,
        summary: null,
        links: [],
        appearance: { avatar: null, cover: null },
        counts: { posts: 0, groups: 0, friends: 0, photos: 0 },
      });
      await t.http().get(`/api/v1/walls/${name}/posts`).set(admin.auth).expect(404);
      await t.http().get(`/api/v1/profiles/${name}/albums`).set(admin.auth).expect(404);
      expect(await commentAuthor()).toMatchObject({ banned: true, avatar: null });

      await as(admin).delete(`/users/${name}/ban`).expect(200);

      const back = await t.http().get(`/api/v1/profiles/${name}`).set(admin.auth).expect(200);
      expect(back.body.banned).toBe(false);
      expect(back.body.appearance.avatar).not.toBeNull();
      await t.http().get(`/api/v1/walls/${name}/posts`).set(admin.auth).expect(200);
      expect(await commentAuthor()).toMatchObject({ banned: false });
      expect((await commentAuthor()).avatar).not.toBeNull();
    });
  });
});
