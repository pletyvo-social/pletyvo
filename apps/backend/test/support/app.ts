import type { INestApplication } from '@nestjs/common';
import { PasswordHasher } from '@nestjs/authentication';
import { ConfigService } from '@nestjs/config';
import {
  InMemoryMailTransport,
  MAIL_MODULE_OPTIONS,
  MailTransport,
} from '@nestjs/mail';
import { OUTBOX_MODULE_OPTIONS, type OutboxRelayOptions } from '@nestjs/outbox';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { APP_OPTIONS, configureApp } from '../../src/app.setup.js';
import { RefreshCookie } from '../../src/auth/refresh-cookie.js';
import {
  SIGNUP_SETTINGS,
  type SignupSettings,
} from '../../src/auth/signup-settings.js';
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
  MAIL_SETTINGS,
  type MailSettings,
} from '../../src/mail/mail-settings.js';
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
  /** Every email the app sent, instead of an SMTP server. */
  mailbox: InMemoryMailTransport;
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
 * that leaves them to a worker). Mail is on, into `mailbox`; sign-up waits
 * for an emailed code only with `emailConfirmation`.
 */
export async function createTestApp({
  throttle = false,
  captcha,
  registration,
  vapid = null,
  relay,
  backgroundJobs = true,
  emailConfirmation = false,
}: {
  throttle?: boolean;
  captcha?: FakeCaptcha;
  registration?: FakeRegistration;
  vapid?: VapidKeys | null;
  relay?: OutboxRelayOptions;
  backgroundJobs?: boolean;
  emailConfirmation?: boolean;
} = {}): Promise<TestApp> {
  const clock = new FakeClock();
  const mailbox = new InMemoryMailTransport();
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
    .useValue({ enabled: backgroundJobs } satisfies BackgroundJobsSettings)
    // Mail into memory, whatever the developer's .env says about SMTP.
    .overrideProvider(MAIL_SETTINGS)
    .useValue({ enabled: true } satisfies MailSettings)
    .overrideProvider(MailTransport)
    .useValue(mailbox)
    // With a sender, which the app takes only from SMTP_FROM.
    .overrideProvider(MAIL_MODULE_OPTIONS)
    .useValue({
      transport: mailbox,
      from: 'Плетиво <no-reply@localhost>',
      retry: false,
    })
    // Off unless asked for, even when .env sets REQUIRE_EMAIL_CONFIRMATION.
    .overrideProvider(SIGNUP_SETTINGS)
    .useValue({ emailConfirmation } satisfies SignupSettings);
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
    moduleRef.createNestApplication({ ...APP_OPTIONS, logger: false }),
  );
  await app.init();
  const config: ConfigService<Env, true> = app.get(ConfigService);
  return {
    app,
    clock,
    http: () => request(app.getHttpServer()),
    origin: config.get('FRONTEND_ORIGIN', { infer: true }),
    mailbox,
  };
}

/**
 * The code of the latest sign-up email to `email`, once the mail sender
 * (a background job) has sent it: the 6 digits that lead its subject.
 */
export async function waitForCode(
  mailbox: InMemoryMailTransport,
  email: string,
): Promise<string> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const mail = mailbox.filter({ to: email.trim().toLowerCase() }).at(-1);
    const code = mail?.subject.match(/^\d{6}/)?.[0];
    if (code) return code;
    if (Date.now() > deadline)
      throw new Error(`No sign-up code was mailed to ${email}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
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
