# Pletyvo backend

NestJS API and ActivityPub server of Pletyvo. Licensed under AGPL-3.0-only.

## Running your own server

The Docker image (`Dockerfile`), a production Compose file (`deploy/compose.yaml`) and the guide to running an instance are in [docs/self-hosting](../../docs/self-hosting/index.md).

## Development

```bash
pnpm install
cp .env.example .env   # then fill in the empty values
pnpm db:up             # Postgres and Redis from compose-dev.yaml
pnpm start:dev
```

## Configuration

Environment variables, from `.env` in development (copy `.env.example`). `src/config/env.schema.ts` checks them with Zod on startup; with a missing or malformed value the app exits and names each problem. `KEY=` with nothing after it is the same as leaving the variable out. Durations are `<number><ms|s|m|h|d>`, such as `15m` or `7d`.

<!-- #region config -->
<!-- Included in docs/self-hosting/configuration.md (VitePress): keep this table self-contained. -->

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `production` or `test`. Production logs JSON and requires https. |
| `PORT` | `3000` | Port the HTTP server listens on. |
| `LOG_LEVEL` | `log` | The least important log lines kept, with every level above it: `verbose`, `debug`, `log`, `warn`, `error` or `fatal`. At `log` the log says what the app does, with a line for each piece of background work done: a sign-up mail or a push sent or dropped, an outbox message handled, an activity delivered to another server or received from one and processed. `warn` keeps only problems. Lines carry ids and activity types, never addresses or names. |
| `DB_HOST` | required | Postgres host. |
| `DB_PORT` | `5432` | Postgres port. |
| `DB_USER` | required | Postgres user, the database's owner: a migration creates the `pg_trgm` extension, which comes with Postgres. |
| `DB_PASSWORD` | required | Postgres password. |
| `DB_NAME` | required | Postgres database. |
| `DB_SSL` | `false` | TLS to Postgres: set `true` when the database is reached over a network you don't control. |
| `DB_RUN_MIGRATIONS` | `true` | Apply pending migrations when the app starts, which suits development. In production set `false` and migrate as a release step before the new version starts (the `migrate` service in `deploy/compose.yaml`), so instances never race to migrate and a failed migration stops the release. |
| `REDIS_URL` | required | Redis, for federation: its cache (remote actors' keys and documents, activities already handled) and its queue of activities to deliver and to process. `redis://[:password@]host:6379[/db]`, or `rediss://` for TLS. |
| `REDIS_PREFIX` | `pletyvo:` | Put before every Redis key, so several instances can share one Redis. |
| `BACKGROUND_JOBS` | `true` | Whether this instance does the background work: hands the outbox's messages to federation, runs federation's queue (delivering activities, processing the ones received), sends Web Push and email (sign-up codes) and runs the cleanup jobs. `false` makes it answer HTTP only and leave that work, stored in Postgres and Redis, to a worker: the same image with `true`. At least one instance must have it `true`, or nothing reaches other servers and no push or email is sent until one does. |
| `INSTANCE_DOMAIN` | required | The host federated addresses use (`@name@INSTANCE_DOMAIN`). Never change it once the instance federates. |
| `INSTANCE_URL` | required | Public origin of the instance. Its host must equal `INSTANCE_DOMAIN`; https in production. Over https the refresh cookie is `__Secure-rt` with Secure, over http `rt`. |
| `INSTANCE_NAME` | required | Name of the instance, shown to people and other servers. |
| `JWT_ACCESS_KEY` | required | HS256 key that signs access tokens, at least 32 bytes: `openssl rand -base64 32`. Never commit one. A new key voids the access tokens issued so far; clients get fresh ones with their refresh cookie. |
| `ACCESS_TOKEN_TTL` | `15m` | Lifetime of an access token. |
| `REFRESH_TOKEN_TTL` | `7d` | Lifetime of one refresh token; every refresh replaces it. |
| `REFRESH_FAMILY_TTL` | `30d` | Lifetime of a sign-in, however often it refreshes. Then the user signs in again. |
| `APP_SIGN_IN_TTL` | `90d` | A sign-in in the phone app ends after this long without use. It has no other end. |
| `DEFAULT_MESSAGE_RETENTION` | `90d` | How long a new chat keeps its messages: `0` (kept), `<n>m` (at least `10m`) or `<n>d` (up to `3650d`). People change it per chat; a change applies to new messages only. |
| `FRONTEND_ORIGIN` | required | Origin of the web app: the only one CORS allows (with credentials), and, with `INSTANCE_URL`, the only one that may use the refresh cookie. It must be on the same site as `INSTANCE_URL` (`app.example.org` and `example.org`), or browsers won't send that SameSite=Strict cookie. |
| `TRUST_PROXY` | none | The reverse proxies in front of the app, whose `X-Forwarded-For` then gives the client's address (rate limits count per address): how many there are (`1`), or their addresses, subnets and `loopback`/`linklocal`/`uniquelocal`, comma-separated. Leave it unset when clients connect directly: then anyone could forge the header. |
| `STICKER_PACK_MAX_STICKERS` | `100` | Maximum live stickers per pack. Set to `0` for unlimited. |
| `MEDIA_STORAGE` | `local` | Where uploaded media is stored: `local` (`MEDIA_DIR`) or `s3`, any S3-compatible store (AWS S3, Cloudflare R2, MinIO, Backblaze B2, ...) set up with the `S3_*` variables. |
| `MEDIA_DIR` | `./var/media` | The directory local storage writes to. With `deploy/compose.yaml`, keep the default: the container is read-only except for the `media` volume at `/app/var/media`, so another path needs its own writable volume mounted there. |
| `VIDEO_MAX_MB` | `100` | The largest video a post takes, in MB; at most 5120. With local storage a reverse proxy must let bodies this large through to `/api/v1/uploads/file`. |
| `VIDEO_MAX_DURATION` | `30m` | The longest video a post takes. |
| `MEDIA_WORK_DIR` | `./var/work` | Where the background jobs put a photo or a video while they check and convert it, with `ffmpeg` and `ffprobe` (in the image already): room for a few of the largest videos, on disk rather than in memory. Emptied after each one. With `deploy/compose.yaml`, keep the default: it is the `work` volume. |
| `LOCAL_UPLOADS_CLEANUP` | `false` | With `MEDIA_STORAGE=local`: `true` deletes, every hour, files uploaded for a post that was never sent, once they are a day old. Does nothing with `s3`: set a lifecycle rule on the bucket's `to_process/` folder. |
| `MEDIA_PUBLIC_URL` | none | Base URL where the stored files are publicly readable: a CDN, an R2 custom domain or `r2.dev` address, a public bucket, or a web server over `MEDIA_DIR`. Media links then point to `{MEDIA_PUBLIC_URL}/{S3_PREFIX}{key}`. Keys are laid out as Mastodon's, `{kind}/{id in folders of three}/{variant}/{random token}.webp`, so only a link finds a file; let the public read files but not list the bucket. Unset: the app serves media itself at `{INSTANCE_URL}/media/{key}`, which works with a private bucket. https in production. |
| `S3_ENDPOINT` | AWS | With `s3`: the endpoint of an S3-compatible store, such as `https://<account>.r2.cloudflarestorage.com` or `http://localhost:9000` (MinIO). Unset for AWS S3. |
| `S3_REGION` | `us-east-1` | With `s3`: `auto` for R2, the bucket's region on AWS. |
| `S3_BUCKET` | required with `s3` | The bucket. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | required with `s3` | A key pair allowed to read, write and delete in the bucket, and nothing more. Never commit one. |
| `S3_FORCE_PATH_STYLE` | `false` | With `s3`: `true` for `https://endpoint/bucket/key` addressing, which MinIO and most self-hosted stores need. |
| `S3_PREFIX` | none | With `s3`: a folder for every key (`pletyvo/`; the trailing slash is added), when the bucket holds other things too. |
| `DEFAULT_LOCALE` | `uk` | Language (`en` or `uk`) for requests that ask for none of them. |
| `ALLOW_NEW_USERS` | `true` | Whether new people can sign up. `false` closes sign-up: `POST /api/v1/auth/register` answers 403 `REGISTRATION_CLOSED`, and `GET /api/v1/instance` tells the web app to say so instead of showing the form. Existing accounts still sign in. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | off | Web Push: notifications in a browser that's closed. Set both, made once with `npx web-push generate-vapid-keys` (one without the other stops the app). The public key is public: `GET /api/v1/instance` gives it to the web app. Changing the pair ends every browser's subscription, so people have to turn notifications on again. Notifications go through the push service of each person's browser (Google for Chrome, Mozilla for Firefox, Apple for Safari): encrypted, with who did what and nothing of what was written, but those services see when one comes. Never commit the private key. |
| `VAPID_SUBJECT` | `INSTANCE_URL` | Who push services may contact about this server: `mailto:admin@example.org` or an https address. Required with the VAPID keys while `INSTANCE_URL` is http (development), since push services refuse an http subject. |
| `PUSH_RELAY_URL` | `https://push.pletyvo.social` | The push relay, which passes notifications on to iPhones with the Pletyvo app: Apple takes them only from the app's publisher. With the VAPID keys set, the server sends them there, encrypted like a browser's: the relay and Apple see which server wrote to which phone, when and how much, never what it says. Change it only if you publish a phone app of your own, with a relay of its own; it must use https in production. |
| `FEDERATION_ALLOW_INSECURE` | `false` | Development only: federation may fetch from and deliver to private addresses (localhost, 10.0.0.0/8, ...) and look people up over plain http, and servers with plain-http inboxes are taken in and delivered to (otherwise they are refused), so two local instances can federate. Never set it in production: the server refuses to start with it on. |
| `REQUIRE_EMAIL_CONFIRMATION` | `false` | Whether sign-up waits for the new address to be confirmed. `true`: `POST /api/v1/auth/register` answers 202 and emails a 6-digit code (also in the subject, for mail apps that fill codes in), valid 10 minutes; the account is created only by `POST /api/v1/auth/register/verify` with that code. Nothing is stored in the database before that: the pending sign-up lives in Redis for at most an hour. An address that already has an account gets the same answers, so sign-up doesn't tell who is here: its owner is emailed a note instead of a code. One address gets at most 10 emails a day. Needs `SMTP_HOST` (the app refuses to start without it). Existing accounts are not affected. |
| `SMTP_HOST` | none | The mail server email goes out through. Unset: no email is sent. The codes are sent by the background jobs (`BACKGROUND_JOBS`), so a worker needs these variables too. |
| `SMTP_PORT` | `587` | `465` is TLS from the first byte; any other port upgrades with STARTTLS, which is required (a server that doesn't offer it is refused), except to localhost. |
| `SMTP_USER`, `SMTP_PASSWORD` | none | The SMTP login: both or neither (one without the other stops the app). Never commit the password. |
| `SMTP_FROM` | required with `SMTP_HOST` | The sender, such as `Pletyvo <no-reply@example.org>`. A name with `( ) , : ; @` or `"` goes in double quotes. In a `.env` read by Node or Docker Compose, the whole value then goes in single quotes: `SMTP_FROM='"Pletyvo (Kyiv)" <no-reply@example.org>'`. Podman's env file keeps quotes as written, so there it is `SMTP_FROM="Pletyvo (Kyiv)" <no-reply@example.org>`. Its domain should have SPF and DKIM set up for the mail server, or the codes land in spam. |
| `HCAPTCHA_SITE_KEY`, `HCAPTCHA_SECRET` | off | [hCaptcha](https://www.hcaptcha.com) on sign-up and sign-in: set both, from the hCaptcha dashboard, to turn it on (one without the other stops the app). The site key is public: `GET /api/v1/instance` gives it to the web app. Then every sign-up and sign-in needs a `captchaToken`, which the backend checks with hCaptcha; while hCaptcha can't be reached they answer 503. hCaptcha is a third-party service: visitors' browsers load its widget from hcaptcha.com, so mention it in the instance's privacy policy. The backend never sends it their address. Never commit the secret. |

<!-- #endregion config -->

The TypeORM CLI (`pnpm migration:run`, ...) and the test setup read only `NODE_ENV` and `DB_*` (`dbEnvSchema`), so migrations run without the app's secrets.

## API

The HTTP API is described in [docs/openapi.yaml](docs/openapi.yaml) (OpenAPI 3.0), generated from the controllers and their Zod schemas. After changing a route or what it answers, run `pnpm openapi` and commit the file: `pnpm test:e2e` fails while it is out of date.

## Federation

ActivityPub, WebFinger and NodeInfo are served by [Fedify](https://fedify.dev) at the instance's root, at the addresses in [docs/urls.md](docs/urls.md), outside the client API. Other servers see what an anonymous visitor sees, less what stays on a wall: every group, people whose profile is open to everyone, and the `public` posts of those people only. Of a person whose profile is for signed-in people or friends only, other servers get just an actor with their name, a small avatar, their keys, inbox and the address of a followers collection that is not served, and WebFinger doesn't find them by name. Their friends on other servers count as signed in: their posts on their own wall, public ones too, go to those friends alone, addressed as posts for friends, with what is said under them; so do their own friend requests and answers, their comments, likes and reactions under a friend's post, and their encrypted messages to friends. What ends what they started still goes out, and can be checked there (the `Undo` of their `Follow` or `Like`, a `Reject`, the `Delete` of their posts and comments). A `public` post on a group's wall by someone whose profile is for signed-in people or friends is shown to anonymous visitors of the web app, but never federated. Remote people can follow the local people and groups other servers see (accepted at once), and get their new public posts. Fedify keeps its cache and its queue of activities to deliver in Redis (`REDIS_URL`); the queue's tasks run in each instance that does the background work (`BACKGROUND_JOBS`).

## Encrypted messages

Private messages are encrypted on people's devices with [`@pletyvo/e2ee`](../../packages/e2ee), and the backend stores and passes on what it can't read: key records (`src/e2ee`), conversations, chat keys, ciphertext and encrypted files (`src/conversations`), the client API (`src/messages`), and what two Pletyvo servers exchange (`src/federation`). The backend never runs that encryption: the package is a dev dependency, used by the tests and absent from the Docker image, and `test/support/e2ee-device.ts` is the reference client a web app can follow. Messages add no environment variables; their limits are constants (`src/e2ee/e2ee-sizes.ts`, `src/conversations/conversation-options.ts`).

How the pieces fit is in [the architecture guide](../../docs/guide/architecture.md#encrypted-messages), and what the encryption does and doesn't protect in [Encrypted messages](../../docs/guide/encrypted-messages.md).

## Tests and lint

```bash
pnpm lint
pnpm test        # unit tests
pnpm test:e2e    # e2e tests (need Postgres and Redis from `pnpm db:up`)
```
