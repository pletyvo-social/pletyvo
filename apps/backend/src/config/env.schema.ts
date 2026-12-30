import { LOG_LEVELS } from '@nestjs/common';
import { z } from 'zod';
import { LOCALES } from '../i18n/locales.js';
import { retentionSchema } from '../conversations/message-retention.js';
import { durationSchema } from './duration.js';

// ConfigModule checks the environment against this schema when the app
// starts, and stops it on any error. A variable set to nothing (`KEY=`, as
// in .env.example) is treated as missing, so its default applies.
const unsetIfEmpty = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema);

const port = z.coerce.number().int().min(1).max(65_535);

/** An absolute URL with no path, query or trailing slash: `https://example.org`. */
const origin = z
  .url({ protocol: /^https?$/ })
  // Zod runs this after a failed format check too: an address URL can't
  // parse is already reported, and must not throw here.
  .refine((value) => !URL.canParse(value) || new URL(value).origin === value, {
    message:
      'expected an origin such as https://example.org (no path or trailing slash)',
  });

/** Express's `trust proxy`, bounded: a hop count or a list, never "everyone". */
const trustProxy = z.union([
  z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1)),
  z
    .string()
    .transform((value) => value.split(',').map((entry) => entry.trim()))
    .pipe(
      z.array(
        z.union([
          z.enum(['loopback', 'linklocal', 'uniquelocal']),
          z.ipv4(),
          z.ipv6(),
          z.cidrv4(),
          z.cidrv6(),
        ]),
      ),
    ),
  z.literal(false),
]);

const baseSchema = z.object({
  NODE_ENV: unsetIfEmpty(
    z.enum(['development', 'production', 'test']).default('development'),
  ),
  // Live stickers per pack. Zero disables the limit.
  STICKER_PACK_MAX_STICKERS: unsetIfEmpty(
    z.coerce.number().int().nonnegative().default(100),
  ),
  PORT: unsetIfEmpty(port.default(3000)),
  // The least important lines the log keeps, with every level above it:
  // `verbose`, `debug`, `log` (what the app does, each finished background
  // job included), `warn`, `error` or `fatal`. `warn` keeps only problems.
  LOG_LEVEL: unsetIfEmpty(z.enum(LOG_LEVELS).default('log')),

  // Postgres. The dev values in .env.example match compose-dev.yaml.
  DB_HOST: unsetIfEmpty(z.string().trim().min(1)),
  DB_PORT: unsetIfEmpty(port.default(5432)),
  DB_USER: unsetIfEmpty(z.string().min(1)),
  DB_PASSWORD: unsetIfEmpty(z.string().min(1)),
  DB_NAME: unsetIfEmpty(z.string().min(1)),
  // TLS to the database: true when it is reached over a network you don't control.
  DB_SSL: unsetIfEmpty(z.stringbool().default(false)),
  // Apply pending migrations when the app starts: handy in development. In
  // production set false and migrate as a release step before the new
  // version starts (the `migrate` service of deploy/compose.yaml), so several
  // instances never race to migrate and a failed migration stops the release.
  DB_RUN_MIGRATIONS: unsetIfEmpty(z.stringbool().default(true)),

  // Redis: federation's cache (remote keys and documents, activities already
  // handled) and its queue of activities to deliver and to process.
  // `redis://[:password@]host:6379[/db]`, or `rediss://` for TLS.
  REDIS_URL: unsetIfEmpty(z.url({ protocol: /^rediss?$/ })),
  // Put before every key, so several instances (or test runs) can share a Redis.
  REDIS_PREFIX: unsetIfEmpty(
    z
      .string()
      .regex(
        /^[A-Za-z0-9_.:-]{1,64}$/,
        'expected letters, digits and _ . : -, such as pletyvo:',
      )
      .default('pletyvo:'),
  ),

  // Whether this instance does the background work: hands the outbox's
  // messages to federation, runs federation's queue (delivering activities
  // and processing the ones received), sends Web Push and runs the cleanup
  // jobs. False makes it answer HTTP only, for a web instance beside one or
  // more workers (the same image with this left true) that do that work. At
  // least one instance must have it true, or nothing reaches other servers
  // and no push is sent: the work waits, stored, until one does.
  BACKGROUND_JOBS: unsetIfEmpty(z.stringbool().default(true)),

  // The host federation addresses are built on (`@name@INSTANCE_DOMAIN`). Never
  // change it once other servers know the instance: every address would break.
  INSTANCE_DOMAIN: unsetIfEmpty(
    z
      .string()
      .regex(
        /^[a-z0-9.-]+(:\d{1,5})?$/,
        'expected a lowercase host, optionally with a port: example.org',
      ),
  ),
  // The instance's public origin; its host must be INSTANCE_DOMAIN, https in production.
  // Also decides the refresh cookie: `__Secure-rt` with Secure over https, `rt` over http.
  INSTANCE_URL: unsetIfEmpty(origin),
  // Shown to people and to other servers (NodeInfo).
  INSTANCE_NAME: unsetIfEmpty(z.string().trim().min(1).max(100)),

  // HS256 key that signs access tokens, used as given (never hashed or padded).
  // At least 32 bytes: `openssl rand -base64 32`. A new key voids every access
  // token issued so far; clients get fresh ones from their refresh cookie.
  JWT_ACCESS_KEY: unsetIfEmpty(
    z.string().refine((value) => Buffer.byteLength(value, 'utf8') >= 32, {
      message:
        'must be at least 32 bytes: generate one with `openssl rand -base64 32`',
    }),
  ),
  // Lifetimes: `250ms`, `30s`, `15m`, `2h`, `7d`.
  ACCESS_TOKEN_TTL: unsetIfEmpty(durationSchema.default('15m')),
  // One refresh token; each refresh replaces it.
  REFRESH_TOKEN_TTL: unsetIfEmpty(durationSchema.default('7d')),
  // One sign-in, however often it refreshes: then the user signs in again.
  REFRESH_FAMILY_TTL: unsetIfEmpty(durationSchema.default('30d')),
  // A sign-in in the phone app ends after this long without use, and has no
  // other end.
  APP_SIGN_IN_TTL: unsetIfEmpty(durationSchema.default('90d')),
  // How long a new chat keeps its messages, read as minutes: `0` keeps them,
  // `<n>m` or `<n>d` from `10m` to `3650d`. People change it per chat; a chat
  // keeps what it had when this changes.
  DEFAULT_MESSAGE_RETENTION: unsetIfEmpty(retentionSchema.prefault('90d')),

  // The web app's origin: allowed by CORS, with credentials, and the only
  // origin (besides INSTANCE_URL) that may use the refresh cookie. On the same
  // site as INSTANCE_URL, or browsers won't send that SameSite=Strict cookie.
  FRONTEND_ORIGIN: unsetIfEmpty(origin),
  // The reverse proxies in front of the app, whose X-Forwarded-For then gives
  // the client's address (rate limits count per address): how many there are
  // (`1`), or their addresses, subnets and `loopback`/`linklocal`/`uniquelocal`,
  // comma-separated. Unset: none, the connection's address is the client's.
  TRUST_PROXY: unsetIfEmpty(trustProxy.default(false)),
  // Where uploaded media is stored: `local` (MEDIA_DIR) or `s3` (any
  // S3-compatible store: AWS S3, Cloudflare R2, MinIO, Backblaze B2, ...).
  MEDIA_STORAGE: unsetIfEmpty(z.enum(['local', 's3']).default('local')),
  // The directory local storage writes to.
  MEDIA_DIR: unsetIfEmpty(z.string().min(1).default('./var/media')),
  // The largest video a post takes, in MB (1024 × 1024 bytes). At most 5120:
  // S3 takes no more in one upload.
  VIDEO_MAX_MB: unsetIfEmpty(
    z.coerce.number().int().min(1).max(5120).default(100),
  ),
  // The longest video a post takes.
  VIDEO_MAX_DURATION: unsetIfEmpty(durationSchema.default('30m')),
  // Where videos are converted: needs room for a few of the largest ones.
  // Emptied after each; on disk rather than in memory.
  MEDIA_WORK_DIR: unsetIfEmpty(z.string().min(1).default('./var/work')),
  // With MEDIA_STORAGE=local: whether files uploaded for a post that was
  // never sent are deleted once a day old. On S3 a lifecycle rule does that.
  LOCAL_UPLOADS_CLEANUP: unsetIfEmpty(z.stringbool().default(false)),
  // Where the stored files are public, when they are: a CDN, an R2 custom
  // domain, a public bucket, a web server over MEDIA_DIR. Media links then
  // point there, `{MEDIA_PUBLIC_URL}/{key}`. Unset: the app serves them at
  // `{INSTANCE_URL}/media/...`, from a private bucket too.
  MEDIA_PUBLIC_URL: unsetIfEmpty(
    z
      .url({ protocol: /^https?$/ })
      .refine(
        (value) => !URL.canParse(value) || !/[?#]/.test(value),
        'expected a base URL without a query or fragment',
      )
      .transform((value) => value.replace(/\/+$/, ''))
      .optional(),
  ),
  // S3, with MEDIA_STORAGE=s3. The endpoint of an S3-compatible store
  // (`https://<account>.r2.cloudflarestorage.com`); unset for AWS itself.
  S3_ENDPOINT: unsetIfEmpty(z.url({ protocol: /^https?$/ }).optional()),
  // `auto` for R2; AWS's region (`eu-central-1`); MinIO's (`us-east-1`).
  S3_REGION: unsetIfEmpty(
    z
      .string()
      .regex(/^[a-z0-9-]+$/, 'expected a region name, such as eu-central-1')
      .default('us-east-1'),
  ),
  S3_BUCKET: unsetIfEmpty(z.string().min(1).optional()),
  // An access key limited to that bucket. Never commit one.
  S3_ACCESS_KEY_ID: unsetIfEmpty(z.string().min(1).optional()),
  S3_SECRET_ACCESS_KEY: unsetIfEmpty(z.string().min(1).optional()),
  // `https://endpoint/bucket/key` addressing: MinIO and most self-hosted stores.
  S3_FORCE_PATH_STYLE: unsetIfEmpty(z.stringbool().default(false)),
  // Prefix for every key (`pletyvo/`), when the bucket holds other things
  // too. A folder: the trailing slash is added when it's missing.
  S3_PREFIX: unsetIfEmpty(
    z
      .string()
      .regex(
        /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*\/?$/,
        'expected folder names, such as pletyvo/ or media/uploads/',
      )
      .refine(
        (value) =>
          !value.split('/').some((part) => part === '.' || part === '..'),
        'expected no . or .. folders',
      )
      .transform((value) => (value.endsWith('/') ? value : `${value}/`))
      .optional(),
  ),
  // The language for requests that don't ask for a supported one.
  DEFAULT_LOCALE: unsetIfEmpty(z.enum(LOCALES).default('uk')),

  // Whether people can create accounts here. False closes sign-up (existing
  // accounts still sign in); the web app shows that instead of the form.
  ALLOW_NEW_USERS: unsetIfEmpty(z.stringbool().default(true)),

  // Whether sign-up waits for a 6-digit code sent to the new email address:
  // the account is created only once the code comes back. Needs SMTP_HOST.
  REQUIRE_EMAIL_CONFIRMATION: unsetIfEmpty(z.stringbool().default(false)),

  // The mail server email goes out through (sign-up codes). Empty: no
  // email is sent. Port 465 is TLS from the first byte; any other port
  // upgrades with STARTTLS, which is required except to localhost.
  SMTP_HOST: unsetIfEmpty(z.string().trim().min(1).optional()),
  SMTP_PORT: unsetIfEmpty(port.default(587)),
  // The SMTP login, a pair: both or neither. Never commit the password.
  SMTP_USER: unsetIfEmpty(z.string().min(1).optional()),
  SMTP_PASSWORD: unsetIfEmpty(z.string().min(1).optional()),
  // The sender: `Pletyvo <no-reply@example.org>`. Required with SMTP_HOST.
  SMTP_FROM: unsetIfEmpty(
    z
      .string()
      .trim()
      .regex(
        // As the mailer reads it (@nestjs/mail), which otherwise stops the
        // app at startup: one local@domain address, bare or after a display
        // name, and a name with ( ) < > [ ] : ; @ \ , or " in double quotes.
        /^(?:(?:"(?:[^"\\]|\\.)*"|[^()<>[\]:;@\\,"]*)\s*<[^<>\s@]+@[^<>\s@]+>|[^<>,;\s@]+@[^<>,;\s@]+)$/,
        'must be one address, or a name and an address; a name with ( ) , : ; @ or " goes in double quotes, such as "Pletyvo (test)" <no-reply@example.org>',
      )
      .optional(),
  ),

  // hCaptcha on sign-up and sign-in: off unless both are set. A third-party
  // service: when on, the web app loads hCaptcha's widget and the backend
  // sends each token to hCaptcha to check (never the visitor's address).
  // The site key is public (`GET /api/v1/instance` gives it to the web app).
  HCAPTCHA_SITE_KEY: unsetIfEmpty(z.guid().optional()),
  // The account's secret, for siteverify. Never commit one.
  HCAPTCHA_SECRET: unsetIfEmpty(z.string().trim().min(1).optional()),

  // Web Push (notifications in a closed browser): off unless both are set.
  // A P-256 key pair, base64url, made once with
  // `npx web-push generate-vapid-keys`. The public key goes to browsers
  // (`GET /api/v1/instance`); changing the pair ends every subscription.
  VAPID_PUBLIC_KEY: unsetIfEmpty(
    z
      .string()
      .regex(
        /^B[A-Za-z0-9_-]{86}$/,
        'expected an 87-character base64url P-256 public key',
      )
      .optional(),
  ),
  // Never commit a real one.
  VAPID_PRIVATE_KEY: unsetIfEmpty(
    z
      .string()
      .regex(
        /^[A-Za-z0-9_-]{43}$/,
        'expected a 43-character base64url P-256 private key',
      )
      .optional(),
  ),
  // Who push services contact about this server: `mailto:admin@example.org`
  // or an https address (web-push refuses any other). INSTANCE_URL when
  // unset, which then has to be https.
  VAPID_SUBJECT: unsetIfEmpty(
    z
      .union([
        z.string().regex(/^mailto:\S+@\S+$/),
        z.url({ protocol: /^https$/ }),
      ])
      .optional(),
  ),

  // The push relay, which passes pushes on to iPhones with the Pletyvo app:
  // Apple takes them only from the app's publisher. The server posts them
  // there, encrypted for the phone. Another one only for an app of one's
  // own; https in production.
  PUSH_RELAY_URL: unsetIfEmpty(origin.default('https://push.pletyvo.social')),

  // Development only: lets federation fetch from and deliver to private
  // addresses (localhost, 10.0.0.0/8, ...) and look people up over plain
  // http, so two local instances can federate. Never in production, where it
  // would let other servers make this one reach into its own network.
  FEDERATION_ALLOW_INSECURE: unsetIfEmpty(z.stringbool().default(false)),
});

export type Env = z.infer<typeof baseSchema>;

/**
 * The database part alone, for the TypeORM CLI and the test setup: a release
 * job that only migrates has no reason to hold JWT_ACCESS_KEY or the other
 * app settings.
 */
export const dbEnvSchema = baseSchema.pick({
  NODE_ENV: true,
  DB_HOST: true,
  DB_PORT: true,
  DB_USER: true,
  DB_PASSWORD: true,
  DB_NAME: true,
  DB_SSL: true,
  DB_RUN_MIGRATIONS: true,
});

export const envSchema = baseSchema.superRefine((env, ctx) => {
  checkMedia(env, ctx);
  checkCaptcha(env, ctx);
  checkVapid(env, ctx);
  checkMail(env, ctx);
  if (env.NODE_ENV === 'production' && env.FEDERATION_ALLOW_INSECURE) {
    ctx.addIssue({
      code: 'custom',
      path: ['FEDERATION_ALLOW_INSECURE'],
      message: 'must be false in production',
    });
  }
  if (
    env.NODE_ENV === 'production' &&
    !env.PUSH_RELAY_URL.startsWith('https:')
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['PUSH_RELAY_URL'],
      message: 'must use https in production',
    });
  }
  // Runs even when a field failed: INSTANCE_URL's own issue says it's invalid.
  if (!URL.canParse(env.INSTANCE_URL)) return;
  const url = new URL(env.INSTANCE_URL);
  if (url.host !== env.INSTANCE_DOMAIN) {
    ctx.addIssue({
      code: 'custom',
      path: ['INSTANCE_URL'],
      message: `host "${url.host}" must match INSTANCE_DOMAIN "${env.INSTANCE_DOMAIN}"`,
    });
  }
  if (env.NODE_ENV === 'production' && url.protocol !== 'https:') {
    ctx.addIssue({
      code: 'custom',
      path: ['INSTANCE_URL'],
      message: 'must use https in production',
    });
  }
});

/** hCaptcha's keys come as a pair: one alone is a half-done setup, not "off". */
function checkCaptcha(env: Env, ctx: z.RefinementCtx): void {
  const pair = [
    ['HCAPTCHA_SITE_KEY', 'HCAPTCHA_SECRET'],
    ['HCAPTCHA_SECRET', 'HCAPTCHA_SITE_KEY'],
  ] as const;
  for (const [present, missing] of pair) {
    if (env[present] && !env[missing]) {
      ctx.addIssue({
        code: 'custom',
        path: [missing],
        message: `is required with ${present}`,
      });
    }
  }
}

/**
 * Confirmation can't work without a mail server, a mail server needs a
 * sender, and the SMTP login comes as a pair.
 */
function checkMail(env: Env, ctx: z.RefinementCtx): void {
  if (env.REQUIRE_EMAIL_CONFIRMATION && !env.SMTP_HOST) {
    ctx.addIssue({
      code: 'custom',
      path: ['SMTP_HOST'],
      message: 'is required with REQUIRE_EMAIL_CONFIRMATION=true',
    });
  }
  if (env.SMTP_HOST && !env.SMTP_FROM) {
    ctx.addIssue({
      code: 'custom',
      path: ['SMTP_FROM'],
      message: 'is required with SMTP_HOST',
    });
  }
  const pair = [
    ['SMTP_USER', 'SMTP_PASSWORD'],
    ['SMTP_PASSWORD', 'SMTP_USER'],
  ] as const;
  for (const [present, missing] of pair) {
    if (env[present] && !env[missing]) {
      ctx.addIssue({
        code: 'custom',
        path: [missing],
        message: `is required with ${present}`,
      });
    }
  }
}

/** The VAPID keys come as a pair, as hCaptcha's do. */
function checkVapid(env: Env, ctx: z.RefinementCtx): void {
  const pair = [
    ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'],
    ['VAPID_PRIVATE_KEY', 'VAPID_PUBLIC_KEY'],
  ] as const;
  for (const [present, missing] of pair) {
    if (env[present] && !env[missing]) {
      ctx.addIssue({
        code: 'custom',
        path: [missing],
        message: `is required with ${present}`,
      });
    }
  }
  // Push services take only an https or mailto subject: an http INSTANCE_URL
  // (a development one) can't stand in for it, or every push would fail.
  if (
    env.VAPID_PUBLIC_KEY &&
    env.VAPID_PRIVATE_KEY &&
    !env.VAPID_SUBJECT &&
    URL.canParse(env.INSTANCE_URL) &&
    new URL(env.INSTANCE_URL).protocol !== 'https:'
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['VAPID_SUBJECT'],
      message:
        'is required with the VAPID keys while INSTANCE_URL is not https (mailto:you@example.org)',
    });
  }
}

/** What MEDIA_STORAGE=s3 can't do without, and media links over https in production. */
function checkMedia(env: Env, ctx: z.RefinementCtx): void {
  if (env.MEDIA_STORAGE === 's3') {
    for (const key of [
      'S3_BUCKET',
      'S3_ACCESS_KEY_ID',
      'S3_SECRET_ACCESS_KEY',
    ] as const) {
      if (!env[key]) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'is required with MEDIA_STORAGE=s3',
        });
      }
    }
  }
  if (
    env.NODE_ENV === 'production' &&
    env.MEDIA_PUBLIC_URL &&
    !env.MEDIA_PUBLIC_URL.startsWith('https:')
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['MEDIA_PUBLIC_URL'],
      message: 'must use https in production',
    });
  }
}
