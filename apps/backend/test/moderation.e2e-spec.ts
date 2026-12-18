import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AdminGuard } from '../src/moderation/admin.guard.js';
import {
  createTestApp,
  newAccount,
  registerUser,
  type TestApp,
} from './support/app.js';

const DAY = 24 * 60 * 60 * 1000;

describe('Moderation (e2e)', () => {
  let t: TestApp;
  let db: DataSource;

  beforeAll(async () => {
    t = await createTestApp();
    db = t.app.get(DataSource);
  });

  afterAll(async () => {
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
    const isAdmin = (controller: object) =>
      /^\/?admin(\/|$)/.test(
        String(Reflect.getMetadata(PATH_METADATA, controller) ?? ''),
      );

    expect(controllers.filter(isAdmin)).not.toHaveLength(0);
    for (const controller of controllers) {
      expect(
        guardsOf(controller).includes(AdminGuard),
        controller.name,
      ).toBe(isAdmin(controller));
      const proto = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        expect(guardsOf(handler), `${controller.name}.${name}`).not.toContain(
          AdminGuard,
        );
      }
    }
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
});
