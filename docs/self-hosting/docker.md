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
Other servers see only what a visitor who isn't signed in would see. They can't find a profile that is hidden from strangers by its name (WebFinger), and its address gives them the person's keys, inbox and shared inbox, and the address of their followers collection (which is not served), and nothing else. Their friends on other servers count as signed in: what goes out from that person goes to those friends alone, as for friends (posts, comments, likes, reactions, friend requests and encrypted messages), and what ends what they started still goes everywhere it went (the `Undo` of a follow or a like, a `Reject`, the `Delete` of their posts and comments). Those keys let other servers check all of it.
:::

## A worker beside the backend

By default the backend does everything: it answers people and other servers, and does the background work, delivering to other servers, processing what they send, Web Push, processing the photos and videos of posts, copying the pictures of people on other servers and the cleanups of old data. That work can run in containers of its own instead, the `worker` service, so it never slows down the answers. The backend then answers HTTP only, and the workers share the work among them.

Start the worker before turning the work off on the backend, so the work never stops:

1. In `.env`, add `worker` to the profiles: `COMPOSE_PROFILES=proxy,worker` (or `COMPOSE_PROFILES=worker` with your own reverse proxy).
2. Start it:

   ```bash
   docker compose up -d
   docker compose logs worker | grep BackgroundJobs
   ```

   The log says `Background jobs on`. For now the backend does the work too, which is safe: no task goes to both. Check that the worker takes federation's tasks: each instance that does listens on the queue's channel, so this prints `2`, the backend and the worker (`pletyvo:` is `REDIS_PREFIX`):

   ```bash
   docker compose exec redis redis-cli PUBSUB NUMSUB pletyvo:fedify:channel
   ```

3. In `.env`, set `BACKGROUND_JOBS=false`, then recreate the backend with it:

   ```bash
   docker compose up -d
   docker compose logs backend | grep BackgroundJobs
   ```

   The backend's log says `Background jobs off`, and the channel has one listener left, the worker. What waits for the work stays near zero (run them again a minute later if not): what other servers must be told, federation's tasks, the pushes to send, the pictures to copy, and the sign-up emails (with `SMTP_HOST` set). The walls of new friends are read a few seconds and ten minutes after the friendship, so the `ZCOUNT` line counts only the reads that are overdue:

   ```bash
   docker compose exec postgres psql -U pletyvo -d pletyvo -tAc 'SELECT count(*) FROM nest_outbox.messages'
   docker compose exec redis redis-cli ZCARD pletyvo:fedify:queue
   docker compose exec redis redis-cli LLEN pletyvo:bull:push:wait
   docker compose exec redis redis-cli LLEN pletyvo:bull:remote-actor-pictures:wait
   docker compose exec redis redis-cli LLEN pletyvo:bull:remote-post-pictures:wait
   docker compose exec redis redis-cli LLEN pletyvo:bull:friend-walls:wait
   docker compose exec redis redis-cli ZCOUNT pletyvo:bull:friend-walls:delayed -inf $(( $(date +%s) * 4096000 ))
   docker compose exec redis redis-cli LLEN pletyvo:bull:mail:wait
   ```

   With `REQUIRE_EMAIL_CONFIRMATION=true`, also sign up with an address of yours and check the code arrives: the worker sends it, and only a worker that reaches the mail server can.

   The first start after the upgrade that brought copies of pictures from other servers reads again every person there who follows someone here or whom someone here follows. So for a while after it the pictures list can hold hundreds of jobs or more: they are done at most two a second, however many workers run. That list should only shrink.

   If they keep growing, set `BACKGROUND_JOBS=true` again and `docker compose up -d`, so the backend takes the work again, and look at the worker's log.

A worker whose queue stops for good (Redis unreachable as it starts) ends itself, and Compose starts it again, so a running worker is one that takes the work.

The worker reads the same `.env` as the backend (Web Push needs its keys there too), except `BACKGROUND_JOBS`, which it sets to `true` itself. It publishes no port and isn't on the network Caddy reaches; it shares the `media` volume, whose old uploads it cleans up, and the `work` volume, where it converts videos.

For more than one worker, set `WORKERS=2` in `.env` and run `docker compose up -d` again. `docker compose up -d --scale worker=3` tries a number for once; the next `up -d` goes back to `WORKERS`.

While no worker runs, nothing is lost: what other servers must be told waits in the database, and deliveries and pushes in Redis, until a worker starts again. Nothing reaches other servers and no push is sent meanwhile.

To go back to one container, set `BACKGROUND_JOBS=true` in `.env` and run `docker compose up -d`, so the backend does the work again; then remove `worker` from `COMPOSE_PROFILES` and stop the workers with `docker compose rm -sf worker`.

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
- Photos and videos of posts are processed in `/app/var/work`: with a read-only container, mount a volume there too.
- Run migrations as a release step with the same image, and set `DB_RUN_MIGRATIONS=false` on the app:

  ```bash
  node node_modules/typeorm/cli.js -d dist/database/data-source.js migration:run
  ```

One container does everything. To split the work, run one that answers HTTP with `BACKGROUND_JOBS=false`, and one or more with the default `true` that do the background work and need no port ([A worker beside the backend](#a-worker-beside-the-backend)). All of them need the same media: one volume on one machine, or [S3 storage](./media-storage.md) across machines.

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
