import { createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { PasswordHasher } from '@nestjs/authentication';
import { ConfigService } from '@nestjs/config';
import request, { type Response } from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { AuthService } from '../src/auth/auth.service.js';
import { RefreshCookie } from '../src/auth/refresh-cookie.js';
import { ActivityLog } from '../src/common/activity-log.js';
import { createTestApp, type FakeClock, TEST_PASSWORD } from './support/app.js';
import type { Env } from '../src/config/env.schema.js';
import { durationMs } from '../src/config/duration.js';

const MINUTE = 60_000;
const PASSWORD = TEST_PASSWORD;

describe('Authentication (e2e)', () => {
  let app: INestApplication<App>;
  let clock: FakeClock;
  let config: ConfigService<Env, true>;
  let cookieName: string;
  let origin: string;
  let accounts = 0;

  beforeAll(async () => {
    ({ app, clock } = await createTestApp());
    config = app.get(ConfigService);
    cookieName = app.get(RefreshCookie).name;
    origin = config.get('FRONTEND_ORIGIN', { infer: true });
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());
  /** A POST from the web app: sign-in and the refresh cookie need its Origin. */
  const fromWebApp = (path: string) =>
    http().post(`/api/v1/auth/${path}`).set('Origin', origin);

  const newAccount = () => {
    accounts += 1;
    return {
      email: `person${accounts}@example.com`,
      password: PASSWORD,
      username: `person_${accounts}`,
    };
  };

  /** The refresh token the response sets, or '' when it clears the cookie. */
  function cookieFrom(res: Response): string | undefined {
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    const cookie = cookies.find((c) => c.startsWith(`${cookieName}=`));
    return cookie?.slice(cookieName.length + 1).split(';')[0];
  }

  async function register(account = newAccount()) {
    const res = await fromWebApp('register').send(account).expect(201);
    return {
      account,
      access: res.body.accessToken as string,
      refresh: cookieFrom(res)!,
    };
  }

  async function login(account: { email: string; password: string }) {
    const res = await fromWebApp('login').send(account).expect(200);
    return {
      access: res.body.accessToken as string,
      refresh: cookieFrom(res)!,
    };
  }

  const refresh = (token: string, from: string | null = origin) => {
    const req = http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${cookieName}=${token}`);
    return from === null ? req : req.set('Origin', from);
  };

  const me = (access: string) =>
    http().get('/api/v1/auth/me').set('Authorization', `Bearer ${access}`);

  it('registers, signs in, and keeps the user signed in across an expired access token', async () => {
    const account = newAccount();
    const res = await fromWebApp('register')
      .set('Accept-Language', 'en')
      .send(account)
      .expect(201);
    expect(res.body).toEqual({
      accessToken: expect.any(String),
      expiresIn: 15 * 60,
    });

    const [cookie] = ([] as string[]).concat(res.headers['set-cookie']);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth(;|$)/);

    const signedIn = await login(account);
    const profile = await me(signedIn.access).expect(200);
    expect(profile.body).toMatchObject({
      username: account.username,
      email: account.email,
      emailVerified: false,
      locale: 'en', // from Accept-Language, as none was given
    });

    clock.advance(16 * MINUTE);
    await me(signedIn.access).expect(401);

    const refreshed = await refresh(signedIn.refresh).expect(200);
    expect(cookieFrom(refreshed)).not.toBe(signedIn.refresh);
    await me(refreshed.body.accessToken).expect(200);
  });

  it('refuses a reused refresh token and ends its whole sign-in', async () => {
    const { refresh: first } = await register();
    const second = cookieFrom(await refresh(first).expect(200))!;

    const reuse = await refresh(first).expect(401);
    expect(reuse.body.errorCode).toBe('SESSION_ENDED');
    expect(cookieFrom(reuse)).toBe('');
    // The successor was handed out in good faith, but the family is revoked.
    await refresh(second).expect(401);
  });

  it('logs out of one sign-in, and then out of all of them', async () => {
    const { account, refresh: laptop } = await register();
    const phone = await login(account);
    const tablet = await login(account);

    const out = await fromWebApp('logout')
      .set('Cookie', `${cookieName}=${laptop}`)
      .expect(204);
    expect(cookieFrom(out)).toBe('');
    await refresh(laptop).expect(401);
    const phoneNext = cookieFrom(await refresh(phone.refresh).expect(200))!;

    await http()
      .post('/api/v1/auth/logout-all')
      .set('Authorization', `Bearer ${tablet.access}`)
      .expect(204);
    await refresh(phoneNext).expect(401);
    await refresh(tablet.refresh).expect(401);
  });

  it('ends a sign-in at its absolute end, however often it was refreshed', async () => {
    const tokenTtl = durationMs(
      config.get('REFRESH_TOKEN_TTL', { infer: true }),
    );
    const familyTtl = durationMs(
      config.get('REFRESH_FAMILY_TTL', { infer: true }),
    );
    const step = Math.floor(tokenTtl * 0.8);

    let { refresh: token } = await register();
    let elapsed = 0;
    while (elapsed + step < familyTtl) {
      clock.advance(step);
      elapsed += step;
      token = cookieFrom(await refresh(token).expect(200))!;
    }
    // The last token is younger than its own TTL, but the family is over.
    clock.advance(familyTtl - elapsed + MINUTE);
    await refresh(token).expect(401);
  });

  it('stores refresh tokens only as SHA-256', async () => {
    const { refresh: token } = await register();
    const db = app.get(DataSource);
    const hash = createHash('sha256').update(token).digest('base64url');

    const [{ raw, hashed }] = await db.query<{ raw: number; hashed: number }[]>(
      `SELECT count(*) FILTER (WHERE r::text LIKE '%' || $1 || '%')::int AS raw,
              count(*) FILTER (WHERE token_hash = $2)::int AS hashed
       FROM refresh_tokens r`,
      [token, hash],
    );
    expect(raw).toBe(0);
    expect(hashed).toBe(1);
  });

  it('answers a taken email or username with 409', async () => {
    const { account } = await register();

    const email = await fromWebApp('register')
      .send({ ...newAccount(), email: account.email.toUpperCase() })
      .expect(409);
    expect(email.body.errorCode).toBe('EMAIL_TAKEN');

    const name = await fromWebApp('register')
      .send({ ...newAccount(), username: account.username.toUpperCase() })
      .expect(409);
    expect(name.body.errorCode).toBe('NAME_TAKEN');
  });

  it('gives an unknown email and a wrong password the same answer, both after a hash check', async () => {
    const { account } = await register();
    const verify = vi.spyOn(app.get(PasswordHasher), 'verify');

    const unknown = await fromWebApp('login')
      .send({ email: 'nobody@example.com', password: PASSWORD })
      .expect(401);
    const wrong = await fromWebApp('login')
      .send({ email: account.email, password: 'not the password' })
      .expect(401);

    expect(unknown.body).toEqual(wrong.body);
    expect(unknown.body.errorCode).toBe('INVALID_CREDENTIALS');
    expect(verify).toHaveBeenCalledTimes(2);
    verify.mockRestore();
  });

  it('answers invalid input with a translated message per field', async () => {
    const res = await fromWebApp('register')
      .set('Accept-Language', 'uk')
      .send({ email: 'not-an-email', password: 'short', username: 'x' })
      .expect(400);

    expect(res.body).toMatchObject({
      statusCode: 400,
      errorCode: 'VALIDATION_FAILED',
    });
    const byPath = Object.fromEntries(
      (res.body.issues as { path: string; message: string }[]).map((i) => [
        i.path,
        i.message,
      ]),
    );
    expect(Object.keys(byPath).sort()).toEqual([
      'email',
      'password',
      'username',
    ]);
    expect(byPath.email).toBe('Введіть правильну адресу електронної пошти.');
    expect(byPath.password).toBe('Щонайменше 8 символів.');
    expect(JSON.stringify(res.body)).not.toContain('short'); // the input isn't echoed
  });

  it('accepts refresh and logout only from the web app', async () => {
    const { refresh: token } = await register();

    const foreign = await refresh(token, 'https://evil.example').expect(403);
    expect(foreign.body.errorCode).toBe('ORIGIN_NOT_ALLOWED');
    await refresh(token, null).expect(403);
    await http()
      .post('/api/v1/auth/logout')
      .set('Cookie', `${cookieName}=${token}`)
      .expect(403);

    // Refused before it was spent.
    await refresh(token).expect(200);
  });

  it('signs in and registers only from the web app', async () => {
    const { account } = await register();
    const attempts = [
      () => http().post('/api/v1/auth/login').send(account),
      () => http().post('/api/v1/auth/register').send(newAccount()),
    ];
    for (const attempt of attempts) {
      // Another site's form posting the attacker's credentials.
      const foreign = await attempt()
        .set('Origin', 'https://evil.example')
        .type('form')
        .expect(403);
      expect(foreign.body.errorCode).toBe('ORIGIN_NOT_ALLOWED');
      expect(cookieFrom(foreign)).toBeUndefined();
      await attempt().expect(403);
    }
  });

  it('keeps the refresh cookie when the refresh fails for another reason', async () => {
    const { refresh: token } = await register();
    const failing = vi
      .spyOn(app.get(AuthService), 'refresh')
      .mockRejectedValueOnce(new Error('the database is down'));

    const res = await refresh(token).expect(500);
    expect(cookieFrom(res)).toBeUndefined();
    failing.mockRestore();
    await refresh(token).expect(200);
  });

  it('lists sign-ins, marks the current one, and ends one on request', async () => {
    const { account, refresh: first } = await register();
    const second = await login(account);
    const sessions = () =>
      http()
        .get('/api/v1/auth/sessions')
        .set('Authorization', `Bearer ${second.access}`)
        .set('Cookie', `${cookieName}=${second.refresh}`)
        .expect(200);

    const listed = (await sessions()).body as {
      id: string;
      current: boolean;
    }[];
    expect(listed).toHaveLength(2);
    expect(listed.filter((s) => s.current)).toHaveLength(1);
    expect(Object.keys(listed[0]).sort()).toEqual(
      ['createdAt', 'current', 'expiresAt', 'id', 'lastUsedAt'].sort(),
    );
    const other = listed.find((s) => !s.current)!;

    // Someone else can't end it.
    const stranger = await register();
    await http()
      .delete(`/api/v1/auth/sessions/${other.id}`)
      .set('Authorization', `Bearer ${stranger.access}`)
      .expect(404);

    await http()
      .delete(`/api/v1/auth/sessions/${other.id}`)
      .set('Authorization', `Bearer ${second.access}`)
      .expect(204);
    await refresh(first).expect(401);
    expect((await sessions()).body).toHaveLength(1);
  });

  it('refuses a disabled account at once, whatever its tokens say', async () => {
    const { account, access, refresh: token } = await register();
    await app
      .get(DataSource)
      .query('UPDATE users SET disabled_at = now() WHERE email = $1', [
        account.email,
      ]);

    await me(access).expect(401);
    await refresh(token).expect(401);
    const res = await fromWebApp('login').send(account).expect(403);
    expect(res.body.errorCode).toBe('ACCOUNT_DISABLED');
  });

  it('logs activity with ids only', async () => {
    const record = vi.spyOn(app.get(ActivityLog), 'record');
    const { account } = await register();
    await fromWebApp('login')
      .send({ ...account, password: 'not the password' })
      .expect(401);

    expect(record.mock.calls.map(([event]) => event)).toEqual([
      'user.registered',
      'user.signed_in',
      'user.sign_in_failed',
    ]);
    const logged = JSON.stringify(record.mock.calls);
    expect(logged).not.toContain(account.email);
    expect(logged).not.toContain(account.username);
    expect(record.mock.calls[0][1]).toEqual({
      userId: expect.any(String),
      actorId: expect.any(String),
    });
    record.mockRestore();
  });

  it('allows the web app, with credentials, through CORS', async () => {
    const allowed = await http()
      .options('/api/v1/auth/refresh')
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'POST')
      .expect(204);
    expect(allowed.headers['access-control-allow-origin']).toBe(origin);
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');

    const foreign = await http()
      .options('/api/v1/auth/refresh')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    // The web app's origin, not this one: the browser refuses the response.
    expect(foreign.headers['access-control-allow-origin']).not.toBe(
      'https://evil.example',
    );
  });
});

describe('Authentication rate limits (e2e)', () => {
  let app: INestApplication<App>;
  let origin: string;

  beforeAll(async () => {
    ({ app, origin } = await createTestApp({ throttle: true }));
  });

  afterAll(async () => {
    await app.close();
  });

  it('slows down repeated sign-in attempts', async () => {
    const attempt = () =>
      request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', origin)
        .send({ email: 'nobody@example.com', password: PASSWORD });
    for (let i = 0; i < 10; i++) await attempt().expect(401);
    const res = await attempt().expect(429);
    expect(res.body.errorCode).toBe('TOO_MANY_REQUESTS');
  });
});
