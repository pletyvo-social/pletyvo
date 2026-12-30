import { randomBytes } from 'node:crypto';
import type { Response } from 'supertest';
import { RefreshCookie } from '../src/auth/refresh-cookie.js';
import type { CaptchaResult } from '../src/captcha/captcha-verifier.js';
import { ActivityLog } from '../src/common/activity-log.js';
import {
  createTestApp,
  type FakeCaptcha,
  type FakeRegistration,
  newAccount,
  refreshCookieFrom,
  registerUser,
  TEST_PASSWORD,
  type TestApp,
  waitForCode,
} from './support/app.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

interface Tokens {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
}

/** What a phone sends: the app's header, no Origin and no cookies. */
const fromApp = (t: TestApp, path: string, body?: object) => {
  const request = t
    .http()
    .post(`/api/v1/auth/app/${path}`)
    .set('X-Pletyvo-App', 'ios/1.0.0')
    .set('Accept-Language', 'en');
  return body ? request.send(body) : request;
};

const fromWebApp = (t: TestApp, path: string, body?: object) =>
  t.http().post(`/api/v1/auth/${path}`).set('Origin', t.origin).send(body);

const me = (t: TestApp, accessToken: string) =>
  t.http().get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`);

const newAttempt = () => randomBytes(16).toString('base64url');

const refresh = (t: TestApp, refreshToken: string, attempt = newAttempt()) =>
  fromApp(t, 'refresh', { refreshToken, attempt });

async function register(t: TestApp, account = newAccount()) {
  const { body } = await fromApp(t, 'register', account).expect(201);
  return { account, ...(body as Tokens) };
}

async function login(t: TestApp, account: { email: string }) {
  const credentials = { email: account.email, password: TEST_PASSWORD };
  const { body } = await fromApp(t, 'login', credentials).expect(200);
  return body as Tokens;
}

const TOKENS = {
  accessToken: expect.any(String),
  expiresIn: 15 * 60,
  refreshToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
};

describe('Signing in from the phone app (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers, signs in and refreshes with tokens in the body', async () => {
    const account = newAccount();
    const answers: Response[] = [];
    const answered = (response: Response) => {
      answers.push(response);
      return response.body as Tokens;
    };

    const registered = answered(
      await fromApp(t, 'register', account).expect(201),
    );
    expect(registered).toEqual(TOKENS);
    const profile = await me(t, registered.accessToken).expect(200);
    expect(profile.body).toMatchObject({
      username: account.username,
      email: account.email,
      locale: 'en', // from Accept-Language, as none was given
    });

    const signedIn = answered(
      await fromApp(t, 'login', {
        email: account.email,
        password: TEST_PASSWORD,
      }).expect(200),
    );
    expect(signedIn).toEqual(TOKENS);

    t.clock.advance(16 * MINUTE);
    await me(t, signedIn.accessToken).expect(401);
    const refreshed = answered(
      await refresh(t, signedIn.refreshToken).expect(200),
    );
    expect(refreshed).toEqual(TOKENS);
    expect(refreshed.refreshToken).not.toBe(signedIn.refreshToken);
    await me(t, refreshed.accessToken).expect(200);

    const { refreshToken } = refreshed;
    answered(await fromApp(t, 'logout', { refreshToken }).expect(204));
    for (const { headers } of answers)
      expect(headers['set-cookie']).toBeUndefined();
  });

  it('answers a lost refresh again', async () => {
    const { refreshToken } = await register(t);
    const attempt = newAttempt();
    const lost = await refresh(t, refreshToken, attempt).expect(200);
    const again = await refresh(t, refreshToken, attempt).expect(200);
    expect(again.body.refreshToken).toBe(lost.body.refreshToken);

    // Any other second use of a token ends the sign-in.
    const reuse = await refresh(t, refreshToken).expect(401);
    expect(reuse.body).toMatchObject({
      errorCode: 'SESSION_ENDED',
      message: 'Your session has ended. Sign in again.',
    });
    await refresh(t, lost.body.refreshToken).expect(401);
  });

  it("needs the app's header", async () => {
    const { account, refreshToken } = await register(t);
    const bodies = {
      register: newAccount(),
      'register/verify': { signupId: 'a'.repeat(22), code: '123456' },
      'register/resend': { signupId: 'a'.repeat(22) },
      login: { email: account.email, password: TEST_PASSWORD },
      refresh: { refreshToken, attempt: newAttempt() },
      logout: { refreshToken },
    };
    const messages = {
      en: 'This address is only for the mobile app.',
      uk: 'Ця адреса лише для мобільного застосунку.',
    };
    for (const [path, body] of Object.entries(bodies)) {
      for (const [language, message] of Object.entries(messages)) {
        const request = t
          .http()
          .post(`/api/v1/auth/app/${path}`)
          .set('Origin', t.origin)
          .set('Accept-Language', language)
          .send(body);
        const { body: refusal } = await request.expect(403);
        expect(refusal).toMatchObject({
          errorCode: 'APP_HEADER_REQUIRED',
          message,
        });
      }
    }
    for (const value of ['', ' ', 'x'.repeat(65)])
      await fromApp(t, 'login', bodies.login)
        .set('X-Pletyvo-App', value)
        .expect(403);

    // Refused before anything was done with them.
    await fromApp(t, 'register', bodies.register).expect(201);
    await refresh(t, refreshToken).expect(200);
  });

  it('needs no Origin, and lets no page of another site in', async () => {
    const { account } = await register(t);
    const credentials = { email: account.email, password: TEST_PASSWORD };
    const web = await t
      .http()
      .post('/api/v1/auth/login')
      .send(credentials)
      .expect(403);
    expect(web.body.errorCode).toBe('ORIGIN_NOT_ALLOWED');
    await fromApp(t, 'login', credentials).expect(200);

    // The header makes a browser ask first, and only the web app may.
    const asked = await t
      .http()
      .options('/api/v1/auth/app/login')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'x-pletyvo-app');
    expect(asked.headers['access-control-allow-origin']).toBe(t.origin);
  });

  it('takes no refresh cookie', async () => {
    const { refresh: web } = await registerUser(t);
    const cookie = `${t.app.get(RefreshCookie).name}=${web}`;
    for (const path of ['refresh', 'logout']) {
      const res = await fromApp(t, path).set('Cookie', cookie).expect(400);
      expect(res.body.errorCode).toBe('VALIDATION_FAILED');
    }
    // Nor the web's token in the body.
    await refresh(t, web).expect(401);

    const kept = await fromWebApp(t, 'refresh')
      .set('Cookie', cookie)
      .expect(200);
    expect(refreshCookieFrom(t.app, kept)).toEqual(expect.any(String));
  });

  it('refuses tokens and attempts it never gave or asked for', async () => {
    const { refreshToken } = await register(t);
    const attempt = newAttempt();
    for (const body of [
      { refreshToken },
      { attempt },
      { refreshToken: refreshToken.slice(1), attempt },
      { refreshToken: `${refreshToken}a`, attempt },
      { refreshToken, attempt: 'a'.repeat(21) },
      { refreshToken, attempt: 'a'.repeat(44) },
      { refreshToken, attempt: `${'a'.repeat(21)}.` },
    ]) {
      const res = await fromApp(t, 'refresh', body).expect(400);
      expect(res.body.errorCode).toBe('VALIDATION_FAILED');
    }
    await refresh(t, refreshToken, 'a'.repeat(43)).expect(200);
  });

  it('signs out one app, and everywhere from the web', async () => {
    const { account, refreshToken: phone } = await register(t);
    const tablet = await login(t, account);
    const web = await fromWebApp(t, 'login', {
      email: account.email,
      password: TEST_PASSWORD,
    }).expect(200);

    // Also with a token already spent: the answer to its refresh was lost.
    const { body: next } = await refresh(t, phone).expect(200);
    await fromApp(t, 'logout', { refreshToken: phone }).expect(204);
    await refresh(t, next.refreshToken).expect(401);
    const { body: kept } = await refresh(t, tablet.refreshToken).expect(200);

    await t
      .http()
      .post('/api/v1/auth/logout-all')
      .set('Authorization', `Bearer ${web.body.accessToken as string}`)
      .expect(204);
    await refresh(t, kept.refreshToken).expect(401);
    // Nothing to sign out of any more, which is fine.
    await fromApp(t, 'logout', { refreshToken: phone }).expect(204);
  });

  it("lists the app's sign-in in GET /auth/sessions", async () => {
    const { accessToken, refreshToken } = await register(t);
    const { body: sessions } = await t
      .http()
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(sessions).toEqual([
      {
        id: expect.any(String),
        createdAt: expect.any(String),
        lastUsedAt: expect.any(String),
        expiresAt: expect.any(String),
        current: false,
      },
    ]);
    const left = Date.parse(sessions[0].expiresAt) - t.clock.now();
    expect(left).toBeGreaterThan(90 * DAY - MINUTE);
    expect(left).toBeLessThanOrEqual(90 * DAY);

    await t
      .http()
      .delete(`/api/v1/auth/sessions/${sessions[0].id}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(204);
    await refresh(t, refreshToken).expect(401);
  });

  it('logs activity with ids only', async () => {
    const record = vi.spyOn(t.app.get(ActivityLog), 'record');
    const { account, refreshToken } = await register(t);
    await fromApp(t, 'login', {
      email: account.email,
      password: 'not the password',
    }).expect(401);
    await fromApp(t, 'logout', { refreshToken }).expect(204);

    expect(record.mock.calls.map(([event]) => event)).toEqual([
      'user.registered',
      'user.signed_in',
      'user.sign_in_failed',
      'user.signed_out',
    ]);
    const logged = JSON.stringify(record.mock.calls);
    for (const secret of [account.email, account.username, refreshToken])
      expect(logged).not.toContain(secret);
  });
});

describe('Signing up from the phone app, with limits on it (e2e)', () => {
  let t: TestApp;
  const registration: FakeRegistration = { open: true };
  const captcha: FakeCaptcha = {
    enabled: true,
    siteKey: '10000000-ffff-ffff-ffff-000000000001',
    check: vi.fn(async (token: string): Promise<CaptchaResult> =>
      token === 'pass' ? 'passed' : 'failed',
    ),
  };

  beforeAll(async () => {
    t = await createTestApp({
      emailConfirmation: true,
      registration,
      captcha,
    });
  });

  afterAll(async () => {
    await t.app.close();
  });

  beforeEach(() => {
    registration.open = true;
    vi.mocked(captcha.check).mockClear();
  });

  it('signs up with an emailed code', async () => {
    const account = newAccount();
    const captchaToken = 'pass';
    const pending = await fromApp(t, 'register', {
      ...account,
      captchaToken,
    }).expect(202);
    expect(pending.body).toEqual({
      signupId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
      email: account.email,
      codeExpiresAt: expect.any(String),
      resendAvailableAt: expect.any(String),
      resendInSeconds: 60,
    });
    const { signupId } = pending.body as { signupId: string };
    await waitForCode(t.mailbox, account.email);

    const tooSoon = await fromApp(t, 'register/resend', {
      signupId,
      captchaToken,
    }).expect(429);
    expect(tooSoon.body.errorCode).toBe('RESEND_TOO_SOON');
    t.clock.advance(MINUTE);
    t.mailbox.clear();
    const resent = await fromApp(t, 'register/resend', {
      signupId,
      captchaToken,
    }).expect(200);
    expect(resent.body).toMatchObject({ signupId, resendInSeconds: 60 });
    const code = await waitForCode(t.mailbox, account.email);

    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
    const refused = await fromApp(t, 'register/verify', {
      signupId,
      code: wrong,
    }).expect(400);
    expect(refused.body.errorCode).toBe('CODE_INVALID');

    const verified = await fromApp(t, 'register/verify', {
      signupId,
      code,
    }).expect(201);
    expect(verified.body).toEqual(TOKENS);
    for (const { headers } of [pending, resent, verified])
      expect(headers['set-cookie']).toBeUndefined();
    const { body } = await me(t, verified.body.accessToken).expect(200);
    expect(body).toMatchObject({ email: account.email, emailVerified: true });
    // A sign-in of the app: the web's are refused there.
    await refresh(t, verified.body.refreshToken).expect(200);
  });

  it('asks for the captcha and refuses closed registration as the web does', async () => {
    const signupId = 'a'.repeat(22);
    const account = newAccount();
    for (const [path, body] of [
      ['register', account],
      ['register/resend', { signupId }],
      ['login', { email: account.email, password: TEST_PASSWORD }],
    ] as const) {
      const res = await fromApp(t, path, body).expect(400);
      expect(res.body.errorCode).toBe('CAPTCHA_FAILED');
    }
    expect(captcha.check).not.toHaveBeenCalled();
    await fromApp(t, 'login', {
      email: account.email,
      password: TEST_PASSWORD,
      captchaToken: 'pass',
    }).expect(401);
    expect(captcha.check).toHaveBeenCalledExactlyOnceWith('pass');

    registration.open = false;
    const captchaToken = 'pass';
    for (const [path, body] of [
      ['register', { ...account, captchaToken }],
      ['register/resend', { signupId, captchaToken }],
      ['register/verify', { signupId, code: '123456' }],
    ] as const) {
      const res = await fromApp(t, path, body).expect(403);
      expect(res.body.errorCode).toBe('REGISTRATION_CLOSED');
    }
    // Without the app's header, hCaptcha isn't asked either.
    await t
      .http()
      .post('/api/v1/auth/app/login')
      .send({ ...account, captchaToken })
      .expect(403);
    expect(captcha.check).toHaveBeenCalledTimes(1);
  });
});

describe('Rate limits for the phone app (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ throttle: true });
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('slows down repeated sign-in attempts', async () => {
    const attempt = () =>
      fromApp(t, 'login', { email: 'nobody@example.com', password: 'guess' });
    for (let i = 0; i < 10; i++) await attempt().expect(401);
    const res = await attempt().expect(429);
    expect(res.body.errorCode).toBe('TOO_MANY_REQUESTS');
  });
});
