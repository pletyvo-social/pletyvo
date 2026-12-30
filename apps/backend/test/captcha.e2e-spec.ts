import { ConfigService } from '@nestjs/config';
import type { CaptchaResult } from '../src/captcha/captcha-verifier.js';
import {
  createTestApp,
  type FakeCaptcha,
  newAccount,
  TEST_PASSWORD,
  type TestApp,
} from './support/app.js';

const SITE_KEY = '10000000-ffff-ffff-ffff-000000000001';

/** hCaptcha's stand-in: `pass` passes, `down` can't be checked, anything else fails. */
function fakeCaptcha(): FakeCaptcha {
  return {
    enabled: true,
    siteKey: SITE_KEY,
    check: vi.fn(async (token: string): Promise<CaptchaResult> =>
      token === 'pass' ? 'passed' : token === 'down' ? 'unavailable' : 'failed',
    ),
  };
}

describe('hCaptcha on sign-up and sign-in (e2e)', () => {
  describe('when the instance turns it on', () => {
    let t: TestApp;
    let captcha: FakeCaptcha;

    beforeAll(async () => {
      captcha = fakeCaptcha();
      t = await createTestApp({ captcha });
    });

    afterAll(async () => {
      await t.app.close();
    });

    beforeEach(() => {
      vi.mocked(captcha.check).mockClear();
    });

    const post = (path: 'register' | 'login', body: object) =>
      t
        .http()
        .post(`/api/v1/auth/${path}`)
        .set('Origin', t.origin)
        .set('Accept-Language', 'en')
        .send(body);

    it('tells the web app the site key', async () => {
      const res = await t.http().get('/api/v1/instance').expect(200);
      expect(res.body).toEqual({
        name: expect.any(String),
        domain: t.app.get(ConfigService).get('INSTANCE_DOMAIN'),
        apiLevel: 1,
        registrationOpen: true,
        captcha: { provider: 'hcaptcha', siteKey: SITE_KEY },
        push: null,
        rules: [],
        video: { maxBytes: 100 * 1024 * 1024, maxSeconds: 1800 },
      });
    });

    it('signs up and signs in with a token hCaptcha accepts', async () => {
      const account = newAccount();
      await post('register', { ...account, captchaToken: 'pass' }).expect(201);
      await post('login', {
        email: account.email,
        password: TEST_PASSWORD,
        captchaToken: 'pass',
      }).expect(200);
      expect(captcha.check).toHaveBeenCalledTimes(2);
      expect(captcha.check).toHaveBeenCalledWith('pass');
    });

    it('refuses a missing or malformed token without asking hCaptcha', async () => {
      const account = newAccount();
      for (const path of ['register', 'login'] as const) {
        for (const captchaToken of [undefined, '', 42, 'x'.repeat(16_385)]) {
          const res = await post(path, { ...account, captchaToken }).expect(
            400,
          );
          expect(res.body).toMatchObject({
            errorCode: 'CAPTCHA_FAILED',
            message: "Confirm that you're not a robot, then try again.",
          });
        }
      }
      expect(captcha.check).not.toHaveBeenCalled();
    });

    it('refuses a token hCaptcha refuses, before creating anything', async () => {
      const account = newAccount();
      const res = await post('register', {
        ...account,
        captchaToken: 'wrong',
      }).expect(400);
      expect(res.body.errorCode).toBe('CAPTCHA_FAILED');
      expect(captcha.check).toHaveBeenCalledWith('wrong');

      // Nothing was created: the same email and name are still free.
      await post('register', { ...account, captchaToken: 'pass' }).expect(201);

      const login = await post('login', {
        email: account.email,
        password: TEST_PASSWORD,
        captchaToken: 'wrong',
      }).expect(400);
      expect(login.body.errorCode).toBe('CAPTCHA_FAILED');
    });

    it("answers 503 while hCaptcha can't check the token", async () => {
      const res = await post('register', {
        ...newAccount(),
        captchaToken: 'down',
      })
        .set('Accept-Language', 'uk')
        .expect(503);
      expect(res.body).toMatchObject({
        errorCode: 'CAPTCHA_UNAVAILABLE',
        message: 'Перевірка на робота зараз недоступна. Спробуйте пізніше.',
      });
    });

    it('checks the origin before spending a call to hCaptcha', async () => {
      const res = await t
        .http()
        .post('/api/v1/auth/login')
        .set('Origin', 'https://evil.example')
        .send({ email: 'a@example.com', password: 'x', captchaToken: 'pass' })
        .expect(403);
      expect(res.body.errorCode).toBe('ORIGIN_NOT_ALLOWED');
      expect(captcha.check).not.toHaveBeenCalled();
    });

    it('still checks the password after the captcha', async () => {
      const account = newAccount();
      await post('register', { ...account, captchaToken: 'pass' }).expect(201);
      const res = await post('login', {
        email: account.email,
        password: 'not the password',
        captchaToken: 'pass',
      }).expect(401);
      expect(res.body.errorCode).toBe('INVALID_CREDENTIALS');
    });
  });

  describe('when the instance leaves it off', () => {
    let t: TestApp;

    beforeAll(async () => {
      t = await createTestApp();
    });

    afterAll(async () => {
      await t.app.close();
    });

    it('tells the web app there is no captcha', async () => {
      const res = await t.http().get('/api/v1/instance').expect(200);
      expect(res.body).toEqual({
        name: expect.any(String),
        domain: t.app.get(ConfigService).get('INSTANCE_DOMAIN'),
        apiLevel: 1,
        registrationOpen: true,
        captcha: null,
        push: null,
        rules: [],
        video: { maxBytes: 100 * 1024 * 1024, maxSeconds: 1800 },
      });
    });

    it('signs up and in without a token, and ignores one sent anyway', async () => {
      const account = newAccount();
      await t
        .http()
        .post('/api/v1/auth/register')
        .set('Origin', t.origin)
        .send({ ...account, captchaToken: 'anything' })
        .expect(201);
      await t
        .http()
        .post('/api/v1/auth/login')
        .set('Origin', t.origin)
        .send({ email: account.email, password: TEST_PASSWORD })
        .expect(200);
    });

    it('ignores an empty, null or malformed token rather than refusing it', async () => {
      const post = (path: 'register' | 'login', body: object) =>
        t
          .http()
          .post(`/api/v1/auth/${path}`)
          .set('Origin', t.origin)
          .send(body);
      const account = newAccount();
      await post('register', account).expect(201);
      for (const captchaToken of ['', null, 42, 'x'.repeat(16_385)]) {
        await post('register', { ...newAccount(), captchaToken }).expect(201);
        await post('login', {
          email: account.email,
          password: TEST_PASSWORD,
          captchaToken,
        }).expect(200);
      }
    });
  });
});
