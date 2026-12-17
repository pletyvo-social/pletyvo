import type { INestApplication } from '@nestjs/common';
import { PasswordHasher } from '@nestjs/authentication';
import { ConfigService } from '@nestjs/config';
import { OUTBOX_MODULE_OPTIONS, type OutboxRelayOptions } from '@nestjs/outbox';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { RefreshCookie } from '../../src/auth/refresh-cookie.js';
import { CaptchaVerifier } from '../../src/captcha/captcha-verifier.js';
import { Registration } from '../../src/instance/registration.js';
import {
  BACKGROUND_JOBS,
  type BackgroundJobsSettings,
} from '../../src/common/background-jobs.js';
import { Clock } from '../../src/common/clock.js';
import type { Env } from '../../src/config/env.schema.js';
import { OUTBOX_OPTIONS } from '../../src/database/outbox.module.js';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
} from '../../src/federation/federation.service.js';
import {
  PUSH_SETTINGS,
  type PushSettings,
  VAPID_KEYS,
  type VapidKeys,
} from '../../src/notifications/web-push.service.js';

/** Real time plus an offset that tests move forward. */
export class FakeClock extends Clock {
  private offset = 0;
  override now(): number {
    return Date.now() + this.offset;
  }
  advance(ms: number): void {
    this.offset += ms;
  }
}

export interface TestApp {
  app: INestApplication<App>;
  clock: FakeClock;
  http: () => ReturnType<typeof request>;
  /** The web app's origin: what sign-in and refresh requests must come from. */
  origin: string;
}

/** ALLOW_NEW_USERS, which a test can flip between requests. */
export type FakeRegistration = { open: Registration['open'] };

/** Stands in for hCaptcha, so tests never call it. */
export type FakeCaptcha = Pick<
  CaptchaVerifier,
  'enabled' | 'siteKey' | 'check'
>;

/**
 * The whole app on this file's database, with a movable clock and cheap
 * password hashing. Rate limits are off unless a test is about them.
 * hCaptcha is off (as without its keys) unless a test passes a fake;
 * sign-up follows ALLOW_NEW_USERS unless a test passes a fake.
 * Federation may reach private addresses, for fake remote servers. Web
 * Push is off unless a test passes VAPID keys; its push services may be
 * anywhere (a fake one on localhost). The outbox's relay runs as in
 * production, with `relay` over its settings (a shorter time per try).
 * The background jobs run unless `backgroundJobs` is false (a web instance
 * that leaves them to a worker).
 */
export async function createTestApp({
  throttle = false,
  captcha,
  registration,
  vapid = null,
  relay,
  backgroundJobs = true,
}: {
  throttle?: boolean;
  captcha?: FakeCaptcha;
  registration?: FakeRegistration;
  vapid?: VapidKeys | null;
  relay?: OutboxRelayOptions;
  backgroundJobs?: boolean;
} = {}): Promise<TestApp> {
  const clock = new FakeClock();
  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(Clock)
    .useValue(clock)
    .overrideProvider(PasswordHasher)
    .useValue(new PasswordHasher({ logN: 10 }))
    // The fake remote servers of federation tests run on localhost.
    .overrideProvider(FEDERATION_SETTINGS)
    .useValue({
      allowPrivateAddress: true,
      httpLookup: true,
      allowInsecure: true,
    } satisfies FederationSettings)
    // Off unless asked for, even when the developer's .env sets VAPID keys.
    .overrideProvider(VAPID_KEYS)
    .useValue(vapid)
    .overrideProvider(PUSH_SETTINGS)
    .useValue({ anyEndpoint: true } satisfies PushSettings)
    // On unless asked for, even when the developer's .env sets BACKGROUND_JOBS=false.
    .overrideProvider(BACKGROUND_JOBS)
    .useValue({ enabled: backgroundJobs } satisfies BackgroundJobsSettings);
  if (relay) {
    builder = builder.overrideProvider(OUTBOX_MODULE_OPTIONS).useValue({
      ...OUTBOX_OPTIONS,
      relay: { ...OUTBOX_OPTIONS.relay, enabled: backgroundJobs, ...relay },
    });
  }
  if (!throttle) {
    builder = builder
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true });
  }
  // Off unless faked, even when the developer's .env sets hCaptcha keys.
  builder = builder.overrideProvider(CaptchaVerifier).useValue(
    captcha ??
      ({
        enabled: false,
        siteKey: null,
        check: () => {
          throw new Error('hCaptcha is off');
        },
      } satisfies FakeCaptcha),
  );
  // Open unless faked, even when the developer's .env sets ALLOW_NEW_USERS=false.
  builder = builder
    .overrideProvider(Registration)
    .useValue(registration ?? ({ open: true } satisfies FakeRegistration));
  const moduleRef = await builder.compile();
  const app: INestApplication<App> = configureApp(
    moduleRef.createNestApplication({ logger: false }),
  );
  await app.init();
  const config: ConfigService<Env, true> = app.get(ConfigService);
  return {
    app,
    clock,
    http: () => request(app.getHttpServer()),
    origin: config.get('FRONTEND_ORIGIN', { infer: true }),
  };
}

export const TEST_PASSWORD = 'correct horse battery';

let accounts = 0;

/** Fresh registration details, unique within the run. */
export function newAccount(prefix = 'person') {
  accounts += 1;
  const name = `${prefix}_${process.pid}_${accounts}`.slice(0, 30);
  return {
    email: `${name}@example.com`,
    password: TEST_PASSWORD,
    username: name,
  };
}

/** The refresh token a response sets, '' when it clears the cookie. */
export function refreshCookieFrom(
  app: INestApplication,
  res: request.Response,
) {
  const name = app.get(RefreshCookie).name;
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  return cookies
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1)
    .split(';')[0];
}

/** Registers a new person and returns its credentials and tokens. */
export async function registerUser(
  { app, http, origin }: TestApp,
  account = newAccount(),
) {
  const res = await http()
    .post('/api/v1/auth/register')
    .set('Origin', origin)
    .send(account)
    .expect(201);
  return {
    account,
    access: res.body.accessToken as string,
    refresh: refreshCookieFrom(app, res)!,
    auth: { Authorization: `Bearer ${res.body.accessToken as string}` },
  };
}
