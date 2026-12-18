import { DataSource } from 'typeorm';
import type { CaptchaResult } from '../src/captcha/captcha-verifier.js';
import { SignupCodes } from '../src/auth/signup-code.js';
import { ActivityLog } from '../src/common/activity-log.js';
import { REDIS } from '../src/common/redis.js';
import type { Redis } from 'ioredis';
import {
  createTestApp,
  type FakeCaptcha,
  type FakeRegistration,
  newAccount,
  refreshCookieFrom,
  type TestApp,
  waitForCode,
} from './support/app.js';

const MINUTE = 60_000;

describe('Email confirmation at sign-up (e2e)', () => {
  let t: TestApp;
  const registration: FakeRegistration = { open: true };
  // Mutable, so a test can turn hCaptcha on.
  const captcha: {
    enabled: boolean;
    siteKey: string | null;
    check: FakeCaptcha['check'];
  } = {
    enabled: false,
    siteKey: null,
    check: vi.fn(async (token: string): Promise<CaptchaResult> =>
      token === 'pass' ? 'passed' : 'failed',
    ),
  };

  beforeAll(async () => {
    t = await createTestApp({ emailConfirmation: true, registration, captcha });
  });

  afterAll(async () => {
    await t.app.close();
  });

  beforeEach(() => {
    registration.open = true;
    captcha.enabled = false;
    captcha.siteKey = null;
    vi.mocked(captcha.check).mockClear();
  });

  const post = (path: string, body: object) =>
    t
      .http()
      .post(`/api/v1/auth/${path}`)
      .set('Origin', t.origin)
      .set('Accept-Language', 'en')
      .send(body);

  const userCount = async (email: string) => {
    const [{ count }] = await t.app
      .get(DataSource)
      .query<{ count: string }[]>(
        'SELECT count(*) FROM users WHERE email = $1',
        [email],
      );
    return Number(count);
  };

  /** Starts a sign-up and returns its id and the code it mailed. */
  const start = async (account = newAccount()) => {
    const res = await post('register', account).expect(202);
    const code = await waitForCode(t.mailbox, account.email);
    return { account, signupId: res.body.signupId as string, code };
  };

  const wrong = (code: string) =>
    String((Number(code) + 1) % 1_000_000).padStart(6, '0');

  it('answers 202, creates no user, and mails a code that leads the subject', async () => {
    const account = newAccount();
    const res = await post('register', account).expect(202);
    expect(res.body).toEqual({
      signupId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
      email: account.email,
      codeExpiresAt: expect.any(String),
      resendAvailableAt: expect.any(String),
      resendInSeconds: 60,
    });
    expect(Date.parse(res.body.codeExpiresAt) - t.clock.now()).toBeGreaterThan(
      9 * MINUTE,
    );
    expect(refreshCookieFrom(t.app, res)).toBeUndefined();
    expect(await userCount(account.email)).toBe(0);

    const code = await waitForCode(t.mailbox, account.email);
    expect(code).toMatch(/^\d{6}$/);
    const mail = t.mailbox.filter({ to: account.email }).at(-1)!;
    expect(mail.subject).toMatch(new RegExp(`^${code} is your sign-up code`));
  });

  it('signs in with the mailed code, with the email verified', async () => {
    const { account, signupId, code } = await start();
    const res = await post('register/verify', { signupId, code }).expect(201);
    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(refreshCookieFrom(t.app, res)).toEqual(expect.any(String));

    const me = await t
      .http()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${res.body.accessToken as string}`)
      .expect(200);
    expect(me.body).toMatchObject({
      email: account.email,
      username: account.username,
      emailVerified: true,
    });
    // Spent: the same code can't make a second account.
    await post('register/verify', { signupId, code })
      .expect(404)
      .expect(({ body }) => expect(body.errorCode).toBe('SIGNUP_NOT_FOUND'));
  });

  it('takes the code with spaces and a newline around it', async () => {
    const { signupId, code } = await start();
    await post('register/verify', { signupId, code: ` ${code}\n` }).expect(201);
  });

  it('refuses a code that is not 6 digits', async () => {
    const { signupId, code } = await start();
    await post('register/verify', { signupId, code: code.slice(1) })
      .expect(400)
      .expect(({ body }) => expect(body.errorCode).toBe('VALIDATION_FAILED'));
  });

  it('refuses a wrong code 5 times, then calls the code expired', async () => {
    const { signupId, code } = await start();
    for (let i = 0; i < 4; i++) {
      await post('register/verify', { signupId, code: wrong(code) })
        .expect(400)
        .expect(({ body }) => expect(body.errorCode).toBe('CODE_INVALID'));
    }
    await post('register/verify', { signupId, code: wrong(code) })
      .expect(400)
      .expect(({ body }) => expect(body.errorCode).toBe('CODE_EXPIRED'));
    await post('register/verify', { signupId, code })
      .expect(400)
      .expect(({ body }) => expect(body.errorCode).toBe('CODE_EXPIRED'));
  });

  it('calls the code expired after 10 minutes, and a new one works', async () => {
    const { account, signupId, code } = await start();
    t.clock.advance(10 * MINUTE + 1);
    await post('register/verify', { signupId, code })
      .expect(400)
      .expect(({ body }) => expect(body.errorCode).toBe('CODE_EXPIRED'));

    t.mailbox.clear();
    await post('register/resend', { signupId }).expect(200);
    const fresh = await waitForCode(t.mailbox, account.email);
    await post('register/verify', { signupId, code: fresh }).expect(201);
  });

  it('forgets the sign-up after an hour', async () => {
    const { signupId, code } = await start();
    t.clock.advance(60 * MINUTE + 1);
    await post('register/verify', { signupId, code })
      .expect(404)
      .expect(({ body }) => expect(body.errorCode).toBe('SIGNUP_NOT_FOUND'));
  });

  it('resends a new code that replaces the old one', async () => {
    const { account, signupId, code } = await start();
    t.clock.advance(MINUTE);
    t.mailbox.clear();
    const res = await post('register/resend', { signupId }).expect(200);
    expect(res.body).toMatchObject({
      signupId,
      email: account.email,
      resendInSeconds: 60,
    });
    const fresh = await waitForCode(t.mailbox, account.email);
    if (fresh !== code) {
      await post('register/verify', { signupId, code })
        .expect(400)
        .expect(({ body }) => expect(body.errorCode).toBe('CODE_INVALID'));
    }
    await post('register/verify', { signupId, code: fresh }).expect(201);
  });

  it('refuses a resend within 60 s, and after 5 sends', async () => {
    const { signupId } = await start();
    await post('register/resend', { signupId })
      .expect(429)
      .expect(({ body }) => expect(body.errorCode).toBe('RESEND_TOO_SOON'));
    for (let i = 0; i < 4; i++) {
      t.clock.advance(MINUTE);
      await post('register/resend', { signupId }).expect(200);
    }
    t.clock.advance(MINUTE);
    await post('register/resend', { signupId })
      .expect(429)
      .expect(({ body }) => expect(body.errorCode).toBe('RESEND_LIMIT'));
  });

  it('answers SIGNUP_NOT_FOUND to a resend for no sign-up', async () => {
    await post('register/resend', { signupId: 'a'.repeat(22) })
      .expect(404)
      .expect(({ body }) => expect(body.errorCode).toBe('SIGNUP_NOT_FOUND'));
  });

  it('sends one address at most 10 codes a day, however it is spelled', async () => {
    const base = newAccount('capped');
    const spellings = [base.email, ` ${base.email.toUpperCase()} `];
    // 2 sign-ups with 5 sends each: 10 emails.
    for (let i = 0; i < 2; i++) {
      const res = await post('register', {
        ...newAccount('capped'),
        email: spellings[i],
      }).expect(202);
      for (let send = 1; send < 5; send++) {
        t.clock.advance(MINUTE);
        await post('register/resend', { signupId: res.body.signupId }).expect(
          200,
        );
      }
    }
    await post('register', { ...newAccount('capped'), email: base.email })
      .expect(429)
      .expect(({ body }) => expect(body.errorCode).toBe('EMAIL_LIMIT'));
  });

  it('answers a taken email like a free one, and tells its owner instead of sending a code', async () => {
    const owner = await start();
    await post('register/verify', {
      signupId: owner.signupId,
      code: owner.code,
    }).expect(201);
    t.mailbox.clear();

    const res = await post('register', {
      ...newAccount(),
      email: owner.account.email,
    }).expect(202);
    expect(res.body).toEqual({
      signupId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
      email: owner.account.email,
      codeExpiresAt: expect.any(String),
      resendAvailableAt: expect.any(String),
      resendInSeconds: 60,
    });
    const notice = async () => {
      await vi.waitFor(() =>
        expect(t.mailbox.filter({ to: owner.account.email })).toHaveLength(1),
      );
      const mail = t.mailbox.filter({ to: owner.account.email })[0];
      expect(mail.subject).toMatch(/^You already have an account/);
      expect(mail.subject + mail.text).not.toMatch(/\d{6}/);
      t.mailbox.clear();
    };
    await notice();

    // No code can finish it, as with a wrong code for a free address.
    const { signupId } = res.body as { signupId: string };
    for (let i = 0; i < 4; i++) {
      await post('register/verify', { signupId, code: owner.code })
        .expect(400)
        .expect(({ body }) => expect(body.errorCode).toBe('CODE_INVALID'));
    }
    await post('register/verify', { signupId, code: owner.code })
      .expect(400)
      .expect(({ body }) => expect(body.errorCode).toBe('CODE_EXPIRED'));

    t.clock.advance(MINUTE);
    await post('register/resend', { signupId }).expect(200);
    await notice();
    expect(await userCount(owner.account.email)).toBe(1);
  });

  it('refuses a taken name before mailing anything: names are public', async () => {
    const { signupId, code, account } = await start();
    await post('register/verify', { signupId, code }).expect(201);
    t.mailbox.clear();
    await post('register', { ...newAccount(), username: account.username })
      .expect(409)
      .expect(({ body }) => expect(body.errorCode).toBe('NAME_TAKEN'));
    expect(t.mailbox.mails).toHaveLength(0);
  });

  it('gives a name to whoever confirms first', async () => {
    const first = await start();
    const second = await start({
      ...newAccount(),
      username: first.account.username,
    });
    await post('register/verify', {
      signupId: second.signupId,
      code: second.code,
    }).expect(201);
    await post('register/verify', {
      signupId: first.signupId,
      code: first.code,
    })
      .expect(409)
      .expect(({ body }) => expect(body.errorCode).toBe('NAME_TAKEN'));
  });

  it('makes one account from two right codes sent at once', async () => {
    const { account, signupId, code } = await start();
    const answers = await Promise.all([
      post('register/verify', { signupId, code }),
      post('register/verify', { signupId, code }),
    ]);
    expect(answers.map((res) => res.status).sort((a, b) => a - b)).toEqual([
      201, 404,
    ]);
    expect(await userCount(account.email)).toBe(1);
  });

  it('refuses to confirm while sign-up is closed', async () => {
    const { signupId, code } = await start();
    registration.open = false;
    await post('register/verify', { signupId, code })
      .expect(403)
      .expect(({ body }) => expect(body.errorCode).toBe('REGISTRATION_CLOSED'));
  });

  it('needs a captcha on resend when hCaptcha is on', async () => {
    const { signupId } = await start();
    t.clock.advance(MINUTE);
    captcha.enabled = true;
    captcha.siteKey = '10000000-ffff-ffff-ffff-000000000001';
    await post('register/resend', { signupId })
      .expect(400)
      .expect(({ body }) => expect(body.errorCode).toBe('CAPTCHA_FAILED'));
    await post('register/resend', { signupId, captchaToken: 'pass' }).expect(
      200,
    );
    expect(captcha.check).toHaveBeenCalledWith('pass');
  });

  it('compares at most 5 of many guesses sent at once', async () => {
    const record = vi.spyOn(t.app.get(ActivityLog), 'record');
    try {
      const { signupId, code } = await start();
      const answers = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          post('register/verify', {
            signupId,
            code: String((Number(code) + 1 + i) % 1_000_000).padStart(6, '0'),
          }),
        ),
      );
      expect(answers.map((res) => res.status)).toEqual(Array(20).fill(400));
      const rejected = record.mock.calls.filter(
        ([event]) => event === 'signup.code_rejected',
      );
      expect(rejected).toHaveLength(5);
      await post('register/verify', { signupId, code })
        .expect(400)
        .expect(({ body }) => expect(body.errorCode).toBe('CODE_EXPIRED'));
    } finally {
      record.mockRestore();
    }
  });

  it('logs sign-up steps with the sign-up id only', async () => {
    const record = vi.spyOn(t.app.get(ActivityLog), 'record');
    try {
      const { signupId, code, account } = await start();
      await post('register/verify', { signupId, code: wrong(code) }).expect(
        400,
      );
      t.clock.advance(MINUTE);
      await post('register/resend', { signupId }).expect(200);
      const events = record.mock.calls.map(([event, ids]) => ({ event, ids }));
      expect(events).toEqual(
        expect.arrayContaining([
          { event: 'signup.started', ids: { signupId } },
          { event: 'signup.code_rejected', ids: { signupId } },
          { event: 'signup.code_resent', ids: { signupId } },
        ]),
      );
      expect(JSON.stringify(record.mock.calls)).not.toContain(account.email);
    } finally {
      record.mockRestore();
    }
  });
});

describe('Sign-up with email confirmation off (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('signs up at once, as before, and mails nothing', async () => {
    const res = await t
      .http()
      .post('/api/v1/auth/register')
      .set('Origin', t.origin)
      .send(newAccount())
      .expect(201);
    expect(res.body.accessToken).toEqual(expect.any(String));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(t.mailbox.mails).toHaveLength(0);
  });
});

describe('Email confirmation: what Redis keeps (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    // No background jobs: the mail job waits in the queue, to be looked at.
    t = await createTestApp({ emailConfirmation: true, backgroundJobs: false });
  });

  afterAll(async () => {
    await t.app.close();
  });

  /** Every string value under this app's Redis prefix, by key. */
  const stored = async () => {
    const redis = t.app.get<Redis>(REDIS);
    const prefix = redis.options.keyPrefix ?? '';
    const values: Record<string, string> = {};
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}*`);
      cursor = next;
      for (const full of keys) {
        const key = full.slice(prefix.length);
        const type = await redis.type(key);
        if (type === 'hash')
          values[key] = JSON.stringify(await redis.hgetall(key));
        else if (type === 'string') values[key] = (await redis.get(key)) ?? '';
        else if (type === 'list')
          values[key] = JSON.stringify(await redis.lrange(key, 0, -1));
      }
    } while (cursor !== '0');
    return values;
  };

  it('holds no code, and no address in the mail queue', async () => {
    const account = newAccount();
    const res = await t
      .http()
      .post('/api/v1/auth/register')
      .set('Origin', t.origin)
      .send(account)
      .expect(202);
    const code = t.app.get(SignupCodes).codeFor(res.body.signupId as string, 1);
    const values = await stored();
    const queued = Object.entries(values).filter(([key]) =>
      key.startsWith('bull:mail:'),
    );
    expect(queued.length).toBeGreaterThan(0);
    for (const [key, value] of Object.entries(values))
      expect(value, key).not.toContain(code);
    for (const [key, value] of queued)
      expect(value, key).not.toContain(account.email);
  });
});
