# Configuration

The backend is configured with environment variables. With the Compose setup, they live in `apps/backend/deploy/.env`. The database host, user and name, `REDIS_URL` and `DB_RUN_MIGRATIONS=false` are already set in `compose.yaml`, and the image itself sets `NODE_ENV=production`.

Every value is checked when the backend starts. If one is missing or malformed, the backend exits, and its log (`docker compose logs backend`) names each problem. Leaving a value empty (`KEY=`) is the same as leaving it out.

In production, `INSTANCE_URL` and `MEDIA_PUBLIC_URL` must use `https://`.

`BACKGROUND_JOBS` is the one setting a backend and its workers don't share: the worker containers set it to `true` themselves, whatever `.env` says, so `BACKGROUND_JOBS=false` there turns the work off on the backend alone ([Docker](./docker.md#a-worker-beside-the-backend), [Podman](./podman.md#a-worker-beside-the-backend)).

## Email and sign-up codes

With `REQUIRE_EMAIL_CONFIRMATION=true`, a new person gets a 6-digit code by email and has 10 minutes to enter it; the account exists only once they do. Until then nothing is written to the database: the sign-up waits in Redis for at most an hour. Accounts made before you turn it on are not affected. With several backends, change it on all of them at once: one still on the old setting creates accounts without a code, unconfirmed like those from before.

It needs a mail server, which the backend reaches over SMTP:

- `SMTP_HOST` and `SMTP_PORT`: your provider's SMTP server. Port `587` upgrades to TLS with STARTTLS, and a server that doesn't offer it is refused; port `465` is TLS from the first byte.
- `SMTP_USER` and `SMTP_PASSWORD`: the login, if the server asks for one. Keep the password out of files you share (with Podman, in a secret: [Podman](./podman.md#email-optional)).
- `SMTP_FROM`: the sender people see, such as `Pletyvo <no-reply@example.org>`. A name with `( ) , : ; @` or `"` goes in double quotes. With Docker Compose, the whole value then goes in single quotes: `SMTP_FROM='"Pletyvo (Kyiv)" <no-reply@example.org>'`. Podman's env file keeps quotes as written, so there it is `SMTP_FROM="Pletyvo (Kyiv)" <no-reply@example.org>`. Set up SPF and DKIM for its domain with your provider, or the codes land in spam.

The emails are sent by the background jobs, so a [worker](./docker.md#a-worker-beside-the-backend) needs the `SMTP_*` settings too. Sign-up never tells whether an address already has an account: that address's owner gets a note instead of a code. To limit abuse, one address gets at most 10 of these emails a day, and a new code can be asked for once a minute, behind hCaptcha when it is on.

## All settings

<!--@include: ../../apps/backend/README.md#config-->

This table is the one in [apps/backend/README.md](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/README.md#configuration), which developers keep up to date.
