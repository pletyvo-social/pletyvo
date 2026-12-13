# Install with Docker Compose

The repository has a ready Compose file, `apps/backend/deploy/compose.yaml`. It runs PostgreSQL, Redis, a one-off migration step, the backend and the web app, and in front of them [Caddy and CrowdSec](./caddy-crowdsec.md): HTTPS with a Let's Encrypt certificate that Caddy gets and renews on its own, and bans for addresses that attack the instance. Postgres and Redis aren't published outside Docker; the backend listens only on `127.0.0.1:3000` and the web app on `127.0.0.1:8080`, for Caddy or a reverse proxy of your own.

To run it with Podman and systemd instead, see [Install with Podman Quadlets](./podman.md).

## 1. Get the code

```bash
git clone https://github.com/pletyvo-social/pletyvo.git
cd pletyvo/apps/backend/deploy
```

## 2. Fill in the settings

```bash
cp .env.example .env
```

Edit `.env`:

- `DB_PASSWORD`: a new random password, for example the output of `openssl rand -base64 24`.
- `JWT_ACCESS_KEY`: a new random key of at least 32 bytes, from `openssl rand -base64 32`.
- `INSTANCE_DOMAIN`, `INSTANCE_URL`: your domain, and `https://` followed by it.
- `FRONTEND_ORIGIN`: where the web app runs. That is usually the same as `INSTANCE_URL`.
- `INSTANCE_NAME`: the name people and other servers see.
- `PLETYVO_VERSION`: the release to run, for the backend and the web app alike. `latest` follows each new release when you [upgrade](./operations.md#upgrading); a release's tag, such as `v0.1.0`, stays on it until you change it.
- `CROWDSEC_BOUNCER_KEY`: a new random key, from `openssl rand -hex 32`. `ACME_EMAIL`: your address for the Let's Encrypt account. Caddy's settings are described in [Caddy and CrowdSec](./caddy-crowdsec.md#settings). To use your own reverse proxy instead of Caddy, remove the `COMPOSE_PROFILES=proxy` line.

Every other setting is described in the [configuration reference](./configuration.md). Keep `.env` private: it holds the instance's secrets, and git ignores it.

## 3. Start it

```bash
docker compose up -d
```

Compose pulls the images from the GitHub Container Registry, then:

1. starts Postgres and Redis and waits until they're healthy;
2. runs `migrate`, which creates or updates the database schema and exits;
3. starts `backend` once the migrations have succeeded;
4. starts `web`, the web app;
5. starts CrowdSec, then Caddy once CrowdSec is ready (building Caddy's image first if no release has published it yet).

Caddy asks Let's Encrypt for the certificate as soon as it starts, so `INSTANCE_DOMAIN` must already point at the server, with ports 80 and 443 open.

Check that everything runs:

```bash
docker compose ps
curl http://127.0.0.1:3000/api/v1/health
curl http://127.0.0.1:8080/healthz
```

`migrate` shows as *exited (0)*: that's expected. The backend's health check answers `{"status":"ok",...}`, the web app's `ok`.

## 4. Make it reachable

With Caddy, the instance is already on `https://` and your domain. Without it, set up your [reverse proxy](./reverse-proxy.md) with HTTPS first. Then register an account and look yourself up from outside:

```bash
curl "https://social.example.org/.well-known/webfinger?resource=acct:yourname@social.example.org"
```

From Mastodon, search for `@yourname@social.example.org`: your profile appears if it's open to everyone.

::: tip Profiles other servers can see
Other servers see only what a visitor who isn't signed in would see. They can't find a profile that is hidden from strangers by its name (WebFinger), and its address gives them the person's keys, inbox and shared inbox, and the address of their followers collection (which is not served), and nothing else. Nothing new goes out from that person: only what ends what they started there (the `Undo` of a follow or a like, a `Reject`, the `Delete` of their posts and comments), which those keys let other servers check.
:::

## The image on its own

The backend image runs anywhere containers do (Kubernetes, Nomad, a PaaS). Each release has one ready, for amd64 and arm64, tagged with the release's version; `latest` is the latest release:

```bash
docker pull ghcr.io/pletyvo-social/pletyvo-backend:v0.1.0
```

Or build it from the repository root:

```bash
docker build -f apps/backend/Dockerfile -t pletyvo-backend .
```

- It runs `node dist/main.js` as an unprivileged user, under [tini](https://github.com/krallin/tini). On `SIGTERM` it finishes what it's doing and exits.
- It listens on `PORT` (3000) and has a built-in health check at `/api/v1/health`.
- Local uploads go to the volume at `/app/var/media`.
- Run migrations as a release step with the same image, and set `DB_RUN_MIGRATIONS=false` on the app:

  ```bash
  node node_modules/typeorm/cli.js -d dist/database/data-source.js migration:run
  ```

Run one backend container for now. The federation queue runs inside it, and local media storage can't be shared between containers.

## The web app's image

The web app is static files, served by nginx. Each release publishes its image beside the backend's, under the same tag: run the same version of both, as Compose does with `PLETYVO_VERSION`.

```bash
docker pull ghcr.io/pletyvo-social/pletyvo-frontend:v0.1.0
```

Or build it from the repository root:

```bash
docker build -f apps/frontend/Dockerfile -t pletyvo-frontend .
```

- It listens on 8080, where the [reverse proxy](./reverse-proxy.md) sends everything that isn't the backend's, and runs as an unprivileged user.
- It takes no settings or environment variables.
- It writes nothing but `/tmp`, so it runs with a read-only file system (`--read-only --tmpfs /tmp`).
- It has a built-in health check at `/healthz`.
