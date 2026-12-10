import { ConfigService } from '@nestjs/config';
import type { CaptchaResult } from '../src/captcha/captcha-verifier.js';
import {
  createTestApp,
  type FakeCaptcha,
  type FakeRegistration,
  newAccount,
  TEST_PASSWORD,
  type TestApp,
} from './support/app.js';

describe('Closing sign-up with ALLOW_NEW_USERS (e2e)', () => {
  let t: TestApp;
  const registration: FakeRegistration = { open: true };
  const captcha: FakeCaptcha = {
    enabled: true,
    siteKey: '10000000-ffff-ffff-ffff-000000000001',
    check: vi.fn(async (): Promise<CaptchaResult> => 'passed'),
  };

  beforeAll(async () => {
    t = await createTestApp({ registration, captcha });
  });

  afterAll(async () => {
    await t.app.close();
  });

  beforeEach(() => {
    registration.open = true;
    vi.mocked(captcha.check).mockClear();
  });

  const post = (path: 'register' | 'login', body: object) =>
    t
      .http()
      .post(`/api/v1/auth/${path}`)
      .set('Origin', t.origin)
      .set('Accept-Language', 'en')
      .send({ ...body, captchaToken: 'token' });

  it('tells the web app whether sign-up is open', async () => {
    const open = await t.http().get('/api/v1/instance').expect(200);
    expect(open.body.registrationOpen).toBe(true);

    registration.open = false;
    const closed = await t.http().get('/api/v1/instance').expect(200);
    expect(closed.body.registrationOpen).toBe(false);
  });

  it('tells other servers the same in NodeInfo', async () => {
    const domain = t.app.get(ConfigService).get('INSTANCE_DOMAIN');
    const nodeInfo = () =>
      t.http().get('/nodeinfo/2.1').set('Host', domain).expect(200);

    expect((await nodeInfo()).body.openRegistrations).toBe(true);
    registration.open = false;
    expect((await nodeInfo()).body.openRegistrations).toBe(false);
  });

  it('refuses new accounts before asking hCaptcha, and still lets people sign in', async () => {
    const existing = newAccount();
    await post('register', existing).expect(201);
    vi.mocked(captcha.check).mockClear();

    registration.open = false;
    const res = await post('register', newAccount()).expect(403);
    expect(res.body).toMatchObject({
      errorCode: 'REGISTRATION_CLOSED',
      message: "This instance isn't taking new accounts.",
    });
    expect(captcha.check).not.toHaveBeenCalled();

    await post('login', {
      email: existing.email,
      password: TEST_PASSWORD,
    }).expect(200);
  });

  it('translates the refusal', async () => {
    registration.open = false;
    const res = await post('register', newAccount())
      .set('Accept-Language', 'uk')
      .expect(403);
    expect(res.body.message).toBe(
      'Реєстрацію нових облікових записів на цьому сервері закрито.',
    );
  });
});
