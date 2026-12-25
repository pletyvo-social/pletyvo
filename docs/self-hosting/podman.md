# Install with Podman Quadlets

Instead of Docker Compose, the instance can run as rootless [Podman](https://podman.io/) containers that systemd starts and restarts: [Quadlet](https://docs.podman.io/en/latest/markdown/podman-systemd.unit.5.html) units, in `apps/backend/deploy/quadlet/`. They run the same containers as `compose.yaml`, [Caddy and CrowdSec](./caddy-crowdsec.md) included, under an ordinary user.

| Unit | What it runs |
| --- | --- |
| `pletyvo.network` | The network the containers talk over, by container name |
| `pletyvo-postgres.container`, `pletyvo-redis.container` | The database and Redis |
| `pletyvo-migrate.container` | The migrations, once Postgres is ready; the backend starts only after they succeed |
| `pletyvo-backend.container`, `pletyvo-web.container` | The backend and the web app, published on `127.0.0.1:3000` and `127.0.0.1:8080`. The web app isn't on `pletyvo.network`, so it can't reach Postgres or Redis |
| `pletyvo-worker.container` (optional, in `quadlet-worker/`) | A [worker](#a-worker-beside-the-backend) that does the background work for the backend, with no port |
| `pletyvo-crowdsec.container` | CrowdSec, its API on `127.0.0.1:8081` |
| `pletyvo-caddy.container` | Caddy, on the host's network: HTTPS with a Let's Encrypt certificate it gets and renews on its own |

Caddy runs on the host's network because a rootless container on a Podman network sees every visitor as the same internal address, and CrowdSec needs the real ones. It reads its routes from `caddy/Caddyfile`, the same file as for Compose, and needs no access to Podman itself. Its admin API is off, so nothing on the machine can change its settings while it runs.

## What you need

- A Linux server with systemd and Podman 4.9 or newer (5.x recommended): check with `podman --version`.
- A domain whose `A` or `AAAA` record points at the server.
- Ports 80 and 443 (TCP) open to the internet, in the server's firewall and the hosting provider's, and 443/UDP as well for HTTP/3.

## 1. Prepare the server

Once, as an administrator (with `sudo`).

### A user for the instance

The containers run as an ordinary user of their own, here `pletyvo`:

```bash
sudo useradd --create-home --shell /bin/bash pletyvo
sudo loginctl enable-linger pletyvo
grep pletyvo /etc/subuid /etc/subgid
```

- `enable-linger` starts the user's systemd at boot and keeps it running while nobody is logged in. Without it the services stop when you log out and don't start after a reboot.
- `grep` should print a line from each file: the user IDs that rootless containers use. `useradd` adds them on most distributions. If it prints nothing, add a range that no other line in those files uses, for example `sudo usermod --add-subuids 200000-265535 --add-subgids 200000-265535 pletyvo`.

### Ports 80 and 443

Rootless containers may not bind ports below 1024 unless the system allows it:

```bash
sudo tee /etc/sysctl.d/90-pletyvo.conf <<'EOF'
net.ipv4.ip_unprivileged_port_start=80
# Optional, for HTTP/3: bigger UDP buffers. Without them Caddy logs
# "failed to sufficiently increase receive buffer size".
net.core.rmem_max=7500000
net.core.wmem_max=7500000
EOF
sudo sysctl --system
```

`sudo echo ... > /etc/sysctl.d/...` doesn't work: the redirect runs as you, not as root, hence `tee`.

The first line lets every program on the machine, not only Caddy, use ports 80 to 1023. Run the instance on a server of its own, where nobody else starts programs.

### Working as that user

Everything from here on runs as `pletyvo`, in a session of its own: `systemctl --user` and rootless Podman need the user's runtime directory, `/run/user/<uid>`, which `su` and `sudo -u` don't set up. Pick one way in:

- Log in over SSH as `pletyvo` (with your public key in `/home/pletyvo/.ssh/authorized_keys`).
- `sudo machinectl shell pletyvo@`, which needs the `systemd-container` package.
- `sudo -iu pletyvo`, then, in the shell it opens:

  ```bash
  export XDG_RUNTIME_DIR=/run/user/$(id -u)
  ```

  Type it as a command of its own once that shell is open, not on the same line as `sudo`. To have it set every time: `echo 'export XDG_RUNTIME_DIR=/run/user/$(id -u)' >> ~/.bashrc`.

Check:

```bash
systemctl --user is-system-running
```

It prints `running` (or `degraded`). `Failed to connect to user scope bus via local transport` means the session isn't set up: log in one of the ways above, and check that lingering is on (`loginctl show-user pletyvo --property=Linger`).

Every `systemctl` and `journalctl` command below takes `--user`. Without it they address the system's services, and `systemctl` answers `Access denied`.

## 2. Copy the files

```bash
git clone https://github.com/pletyvo-social/pletyvo.git
cd pletyvo/apps/backend/deploy

mkdir -p ~/.config/containers/systemd/pletyvo ~/.config/pletyvo
cp quadlet/* ~/.config/containers/systemd/pletyvo/
cp -r caddy crowdsec ~/.config/pletyvo/
cp .env.example ~/.config/pletyvo/pletyvo.env
chmod 600 ~/.config/pletyvo/pletyvo.env
```

From now on the copies under `~/.config` are what runs: edit those, not the repository's files. `chmod 600` keeps `pletyvo.env` to its owner: it holds settings other users of the machine have no business reading, even with the secrets kept apart.

## 3. Fill in the settings

The settings live in two places:

- `~/.config/pletyvo/pletyvo.env`: the backend's.
- `~/.config/containers/systemd/pletyvo/*.container`: Caddy's and CrowdSec's. Caddy doesn't read `pletyvo.env`, which holds the backend's secrets.

### Secrets

The database password, the key that signs access tokens and CrowdSec's key are Podman secrets, kept out of the settings file:

```bash
openssl rand -base64 24 | tr -d '\n' | podman secret create pletyvo-db-password -
openssl rand -base64 32 | tr -d '\n' | podman secret create pletyvo-jwt-access-key -
openssl rand -hex 32 | tr -d '\n' | podman secret create pletyvo-crowdsec-bouncer-key -
```

### The backend

Edit `~/.config/pletyvo/pletyvo.env` as in [Install with Docker Compose](./docker.md#_2-fill-in-the-settings), except:

- leave `DB_PASSWORD`, `JWT_ACCESS_KEY` and `CROWDSEC_BOUNCER_KEY` empty: the secrets above set them, as they do `VAPID_PRIVATE_KEY` and `HCAPTCHA_SECRET` when you turn those on ([below](#web-push-and-hcaptcha-optional));
- leave `BACKGROUND_JOBS` as it is: the units set it ([A worker beside the backend](#a-worker-beside-the-backend));
- `PLETYVO_VERSION`, `BACKEND_PORT`, `WEB_PORT` and everything from `COMPOSE_PROFILES` down (`ACME_EMAIL`, the ports, CrowdSec's and the access log's settings) are for Compose only. The Quadlets ignore them.

### Caddy

In `~/.config/containers/systemd/pletyvo/pletyvo-caddy.container`, set both:

```ini
Environment=INSTANCE_DOMAIN=social.example.org
Environment=ACME_EMAIL=you@example.org
```

- `INSTANCE_DOMAIN`: the same domain as in `pletyvo.env`. Left as `social.example.org`, Caddy asks for a certificate for that domain and never gets one.
- `ACME_EMAIL`: your address for the Let's Encrypt account. Left empty, Caddy doesn't start, and its log says `parsing caddyfile tokens for 'email': wrong argument count`.

That is all the certificate needs, as long as the domain points at the server and ports 80 and 443 are open ([The certificate](./caddy-crowdsec.md#the-certificate)). CrowdSec's one setting, `DISABLE_ONLINE_API`, is in `pletyvo-crowdsec.container`: `true` by default, which shares nothing; `false` adds CrowdSec's community blocklist and in exchange reports the addresses that attacked you ([how to turn it on](./caddy-crowdsec.md#crowdsec-s-central-api)).

### Web Push and hCaptcha (optional)

Both are off until their keys are set ([configuration](./configuration.md)). Their public halves, `VAPID_PUBLIC_KEY` (with `VAPID_SUBJECT`) and `HCAPTCHA_SITE_KEY`, go in `pletyvo.env`. The private halves go in Podman secrets. `read -rs` asks for the value without showing it or keeping it in the shell's history: paste it and press Enter.

```bash
# The privateKey of `npx -y web-push generate-vapid-keys`
read -rs KEY && printf '%s' "$KEY" | podman secret create pletyvo-vapid-private-key - && unset KEY
# hCaptcha's secret, from its dashboard
read -rs KEY && printf '%s' "$KEY" | podman secret create pletyvo-hcaptcha-secret - && unset KEY
```

In `pletyvo-backend.container`, remove the `#` in front of the matching `Secret=pletyvo-vapid-private-key` and `Secret=pletyvo-hcaptcha-secret` lines, and in `pletyvo-worker.container` too if you run one.

### Email (optional)

Sign-up codes (`REQUIRE_EMAIL_CONFIRMATION=true`) need a mail server ([configuration](./configuration.md)). `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_FROM` go in `pletyvo.env`; the password goes in a Podman secret:

```bash
read -rs KEY && printf '%s' "$KEY" | podman secret create pletyvo-smtp-password - && unset KEY
```

In `pletyvo-backend.container`, remove the `#` in front of the `Secret=pletyvo-smtp-password` line, and in `pletyvo-worker.container` too if you run one: the worker is what sends the mail.

### Pictures in S3 (optional)

By default pictures go to the `pletyvo-media` volume. To keep them in an S3-compatible bucket instead ([Media storage](./media-storage.md)), put the key pair in Podman secrets. `read -rs` asks for the value without showing it or keeping it in the shell's history: paste it and press Enter.

```bash
read -rs KEY && printf '%s' "$KEY" | podman secret create pletyvo-s3-access-key-id - && unset KEY
read -rs KEY && printf '%s' "$KEY" | podman secret create pletyvo-s3-secret-access-key - && unset KEY
```

In `pletyvo-backend.container` (and `pletyvo-worker.container`), remove the `#` in front of the two `Secret=pletyvo-s3-…` lines. The rest isn't secret and goes in `pletyvo.env`, for example for Cloudflare R2:

```ini
MEDIA_STORAGE=s3
S3_BUCKET=pletyvo-media
S3_REGION=auto
S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com
# Optional: a public bucket or a CDN in front of it
# MEDIA_PUBLIC_URL=https://media.example.org
```

Don't also set `S3_ACCESS_KEY_ID` or `S3_SECRET_ACCESS_KEY` in `pletyvo.env`: keep one place for each value. To change the key later, run the same commands with `podman secret create --replace` and restart the backend.

### Release

The units start on `latest`, the newest release. To start on a release of your choice instead, change the tag in the `Image=` lines of `pletyvo-backend.container`, `pletyvo-migrate.container`, `pletyvo-web.container` and `pletyvo-caddy.container`, the same in all four, and in `pletyvo-worker.container` if you run one. [Upgrading](#upgrading) changes those tags for you.

## 4. Start it

```bash
systemctl --user daemon-reload
systemctl --user start pletyvo-postgres pletyvo-redis pletyvo-backend pletyvo-web pletyvo-crowdsec pletyvo-caddy
```

`daemon-reload` turns the `.container` files into services: run it again after every change to them. The order on the `start` line doesn't matter, each unit waits for the ones it needs: starting `pletyvo-backend` runs `pletyvo-migrate` first, which waits for Postgres. The units have an `[Install]` section, so they start again at boot, with no `systemctl enable`.

The first start pulls the images, which takes a while. Caddy's image (`pletyvo-caddy`, Caddy with CrowdSec's bouncer) is published with each release; if it isn't there yet, build it once from the repository with `podman build -t ghcr.io/pletyvo-social/pletyvo-caddy:latest caddy` in `apps/backend/deploy`.

Check that everything runs:

```bash
systemctl --user list-units 'pletyvo-*'
curl http://127.0.0.1:3000/api/v1/health
curl http://127.0.0.1:8080/healthz
```

Every unit is `active`; `pletyvo-migrate` is `active (exited)`, as a step that runs once should be. If one is `failed` or keeps restarting, see [When something doesn't start](#when-something-doesn-t-start).

Then CrowdSec:

```bash
podman exec pletyvo-crowdsec cscli bouncers list
podman exec pletyvo-crowdsec cscli metrics
podman exec pletyvo-crowdsec cscli decisions list
podman exec pletyvo-crowdsec cscli capi status
```

- `bouncers list` shows `caddy`, with a recent *Last API pull*: Caddy gets the ban list.
- `metrics` counts the lines read from `/var/log/caddy/access.log` once the site has had visitors: CrowdSec reads Caddy's log.
- `decisions list` shows the current bans, often none at first. With the central API on, the community blocklist shows only with `--all`, and `cscli metrics` counts it under its origin, `CAPI`.
- `capi status` says whether CrowdSec reaches its central API. With the default `DISABLE_ONLINE_API=true` it reports that no central API is configured, which is expected.

Then check the certificate from outside:

```bash
curl -I https://social.example.org
journalctl --user -u pletyvo-caddy -o cat | grep -i 'certificate obtained'
```

Register an account and look yourself up, as in [Install with Docker Compose](./docker.md#_4-make-it-reachable).

To check what systemd makes of the units before starting them:

```bash
/usr/lib/systemd/system-generators/podman-system-generator --user --dryrun
```

## A worker beside the backend

By default the backend does everything: it answers people and other servers, and does the background work, delivering to other servers, processing what they send, Web Push, processing the photos and videos of posts, copying the pictures of people on other servers and the cleanups of old data. That work can run in containers of its own instead, workers, so it never slows down the answers. The backend then answers HTTP only, and the workers share the work among them.

The worker's unit is kept apart, in `quadlet-worker/`, so that `cp quadlet/*` installs one backend that does it all. Start the worker before turning the work off on the backend, so the work never stops:

1. Copy the unit, and remove the `#` in front of the same `Secret=` lines as in your `pletyvo-backend.container` (Web Push, hCaptcha, S3), with the same `Image=` tag:

   ```bash
   cp quadlet-worker/pletyvo-worker.container ~/.config/containers/systemd/pletyvo/
   ```

2. Start it:

   ```bash
   systemctl --user daemon-reload
   systemctl --user start pletyvo-worker
   journalctl --user -u pletyvo-worker -o cat | grep BackgroundJobs
   ```

   The log says `Background jobs on`. For now the backend does the work too, which is safe: no task goes to both. Check that the worker takes federation's tasks: each instance that does listens on the queue's channel, so this prints `2`, the backend and the worker (`pletyvo:` is `REDIS_PREFIX`):

   ```bash
   podman exec pletyvo-redis redis-cli PUBSUB NUMSUB pletyvo:fedify:channel
   ```

3. In `pletyvo-backend.container`, remove the `#` in front of `Environment=BACKGROUND_JOBS=false`, then:

   ```bash
   systemctl --user daemon-reload
   systemctl --user restart pletyvo-backend
   journalctl --user -u pletyvo-backend -o cat | grep BackgroundJobs
   ```

   The backend's log says `Background jobs off`, and the channel has one listener left, the worker. What waits for the work stays near zero (run them again a minute later if not): what other servers must be told, federation's tasks, the pushes to send, the pictures to copy, and the sign-up emails (with `SMTP_HOST` set). The walls of new friends are read a few seconds and ten minutes after the friendship, so the `ZCOUNT` line counts only the reads that are overdue:

   ```bash
   podman exec pletyvo-postgres psql -U pletyvo -d pletyvo -tAc 'SELECT count(*) FROM nest_outbox.messages'
   podman exec pletyvo-redis redis-cli ZCARD pletyvo:fedify:queue
   podman exec pletyvo-redis redis-cli LLEN pletyvo:bull:push:wait
   podman exec pletyvo-redis redis-cli LLEN pletyvo:bull:remote-actor-pictures:wait
   podman exec pletyvo-redis redis-cli LLEN pletyvo:bull:remote-post-pictures:wait
   podman exec pletyvo-redis redis-cli LLEN pletyvo:bull:friend-walls:wait
   podman exec pletyvo-redis redis-cli ZCOUNT pletyvo:bull:friend-walls:delayed -inf $(( $(date +%s) * 4096000 ))
   podman exec pletyvo-redis redis-cli LLEN pletyvo:bull:mail:wait
   ```

   With `REQUIRE_EMAIL_CONFIRMATION=true`, also sign up with an address of yours and check the code arrives: the worker sends it, and only a worker that reaches the mail server can.

   The first start after the upgrade that brought copies of pictures from other servers reads again every person there who follows someone here or whom someone here follows. So for a while after it the pictures list can hold hundreds of jobs or more: they are done at most two a second, however many workers run. That list should only shrink.

   If they keep growing, put the `#` back in front of `Environment=BACKGROUND_JOBS=false` and restart the backend, which takes the work again, and look at the worker's log.

The worker reads the same `pletyvo.env` and secrets as the backend, sets `BACKGROUND_JOBS=true` itself, publishes no port, and shares the `pletyvo-media` volume, whose old uploads it cleans up, and `pletyvo-work`, where it converts videos. A worker that fails its health check is killed and started again, as the backend is. One whose queue stops for good (Redis unreachable as it starts) ends itself and is started again too, so a running worker is one that takes the work.

For a second worker, copy the unit under a new name and give its container that name:

```bash
cd ~/.config/containers/systemd/pletyvo
sed 's/^ContainerName=pletyvo-worker$/ContainerName=pletyvo-worker-2/' pletyvo-worker.container > pletyvo-worker-2.container
systemctl --user daemon-reload
systemctl --user start pletyvo-worker-2
```

While no worker runs, nothing is lost: what other servers must be told waits in the database, and deliveries and pushes in Redis, until a worker starts again. Nothing reaches other servers and no push is sent meanwhile.

To go back to one container, put the `#` back in front of `Environment=BACKGROUND_JOBS=false`, `daemon-reload` and restart `pletyvo-backend`, so it does the work again. Then stop every worker, naming each one you made (removing a unit doesn't stop its container), and remove their units:

```bash
systemctl --user stop pletyvo-worker pletyvo-worker-2
rm ~/.config/containers/systemd/pletyvo/pletyvo-worker*.container
systemctl --user daemon-reload
```

## Changing settings

| After changing | Run |
| --- | --- |
| `pletyvo.env` | `systemctl --user restart pletyvo-backend`, and each `pletyvo-worker` |
| A `.container` file | `systemctl --user daemon-reload`, then `systemctl --user restart` that unit |
| `caddy/Caddyfile` | `systemctl --user restart pletyvo-caddy` |
| A Podman secret | `systemctl --user restart` the units that use it, except `pletyvo-db-password`: see below |
| `DISABLE_ONLINE_API` in `pletyvo-crowdsec.container` | `systemctl --user daemon-reload`, then `systemctl --user restart pletyvo-crowdsec`, then check with `cscli capi status` |

The database keeps the password it was created with, so replacing `pletyvo-db-password` alone locks the backend out. Change it in the database first, then the secret, then restart what uses it:

```bash
NEW=$(openssl rand -base64 24 | tr -d '\n')
printf "ALTER ROLE pletyvo PASSWORD '%s';\n" "$NEW" | podman exec -i pletyvo-postgres psql -U pletyvo -d pletyvo
printf '%s' "$NEW" | podman secret create --replace pletyvo-db-password - && unset NEW
systemctl --user restart pletyvo-migrate pletyvo-backend
```

## When something doesn't start

A unit's log, without the container labels Podman adds to every line (`-o cat`):

```bash
journalctl --user -u pletyvo-caddy -n 50 --no-pager -o cat
journalctl --user -u pletyvo-backend --since "10 min ago" --no-pager -o cat
```

A unit that fails several times in a row is given up on: `systemctl --user status` says `Start request repeated too quickly`, and it stays `failed` after you fix the cause. Clear that and start it again:

```bash
systemctl --user reset-failed pletyvo-caddy
systemctl --user restart pletyvo-caddy
```

| What you see | What it means |
| --- | --- |
| `Failed to connect to user scope bus via local transport` | The shell has no user session: see [Working as that user](#working-as-that-user). |
| `Access denied` from `systemctl` | `--user` is missing. |
| Caddy: `parsing caddyfile tokens for 'email': wrong argument count` | `ACME_EMAIL` is empty in `pletyvo-caddy.container`. Set it, then `daemon-reload`, `reset-failed` and `restart`. |
| Caddy: `permission denied` on port 80 or 443 | `net.ipv4.ip_unprivileged_port_start` isn't applied: see [Ports 80 and 443](#ports-80-and-443). |
| Caddy keeps retrying the certificate | The domain doesn't point at the server yet, or ports 80 and 443 are closed. Its log says which. |
| Caddy: `failed to sufficiently increase receive buffer size` | Harmless, HTTP/3 only. The `net.core` lines in [Ports 80 and 443](#ports-80-and-443) remove it. |
| The backend or a worker restarts over and over | Its log names the setting it rejects: usually one missing or wrong in `pletyvo.env`, or `MEDIA_STORAGE=s3` without the S3 secrets. |
| `no such secret` when the backend or a worker starts | The unit names a Podman secret that doesn't exist yet: create it ([Secrets](#secrets)), or put the `#` back in front of that `Secret=` line. |
| The backend stays stopped after a restart of `pletyvo-migrate` | A migration failed: `journalctl --user -u pletyvo-migrate -o cat` says why. [Upgrading](#upgrading) runs them before anything stops instead. |

## Upgrading

Name the release to move to, pull its images, apply its migrations with a container of their own while the old backend keeps serving, and only once they succeeded point the units at it and restart:

```bash
NEW=v0.3.0   # the release's tag
podman pull ghcr.io/pletyvo-social/pletyvo-backend:$NEW ghcr.io/pletyvo-social/pletyvo-frontend:$NEW ghcr.io/pletyvo-social/pletyvo-caddy:$NEW

podman run --rm --network pletyvo \
  --env-file ~/.config/pletyvo/pletyvo.env \
  -e DB_HOST=pletyvo-postgres -e DB_PORT=5432 -e DB_USER=pletyvo -e DB_NAME=pletyvo \
  --secret pletyvo-db-password,type=env,target=DB_PASSWORD \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  ghcr.io/pletyvo-social/pletyvo-backend:$NEW node node_modules/typeorm/cli.js -d dist/database/data-source.js migration:run \
  && sed -i -E "s|^(Image=ghcr\.io/pletyvo-social/pletyvo-[a-z]+):.*|\1:$NEW|" ~/.config/containers/systemd/pletyvo/pletyvo-*.container \
  && systemctl --user daemon-reload \
  && systemctl --user restart pletyvo-backend pletyvo-web pletyvo-caddy
```

With [workers](#a-worker-beside-the-backend), add each to the last line: `pletyvo-backend pletyvo-worker pletyvo-web pletyvo-caddy`.

The migrations run in a single transaction: if one fails, nothing changes, nothing is restarted, and the old backend (and workers) keep running on the old schema. The output says why. Fix the cause (or wait for a release that fixes it), then run the same commands again.

Until the migrations succeed, the units still name the release that runs. A backend or worker that restarts meanwhile, or after a failed migration (a crash, a failed health check, a reboot), starts that release again, never the new one on the old schema. That is why the new release is pulled by its tag: pulling `latest` would change what the units start at once. Once the migrations succeed, `sed` points every Pletyvo `Image=` line at the new tag (Postgres, Redis and CrowdSec keep theirs), so the units stay on that release from then on.

Don't enable `podman auto-update` for these units: it would restart the backend without its migrations. Restarting `pletyvo-migrate` itself still works, as before, but it stops the backend first, so a failed migration leaves it stopped.

A release can also change the files in `apps/backend/deploy`. After `git pull`, compare them with your copies (`diff -r quadlet ~/.config/containers/systemd/pletyvo`, and `diff quadlet-worker/pletyvo-worker.container ~/.config/containers/systemd/pletyvo/pletyvo-worker.container` with a worker) and carry over what changed, keeping your own settings.

### To the release with the keys in Podman secrets

From this release on, `pletyvo-backend.container` reads `JWT_ACCESS_KEY` from a Podman secret, and `VAPID_PRIVATE_KEY` and `HCAPTCHA_SECRET` too once you remove the `#` in front of their lines. An instance set up before keeps them in `pletyvo.env`. Before taking the new units, move each one that is set there into its secret, with the same value, then empty it in `pletyvo.env`:

```bash
cd ~/.config/pletyvo
for pair in JWT_ACCESS_KEY:pletyvo-jwt-access-key VAPID_PRIVATE_KEY:pletyvo-vapid-private-key HCAPTCHA_SECRET:pletyvo-hcaptcha-secret; do
  VALUE=$(sed -n "s/^[[:space:]]*${pair%%:*}=//p" pletyvo.env | tail -n 1)
  [ -n "$VALUE" ] && printf '%s' "$VALUE" | podman secret create "${pair#*:}" - && sed -i "s/^[[:space:]]*${pair%%:*}=.*/${pair%%:*}=/" pletyvo.env
done
unset VALUE
chmod 600 pletyvo.env
podman secret exists pletyvo-jwt-access-key || echo 'No JWT_ACCESS_KEY was moved: create pletyvo-jwt-access-key yourself (Secrets) before taking the new units'
podman secret ls
```

`podman secret ls` lists the secrets made. Then take the new units and remove the `#` in front of the `Secret=` lines of the secrets it lists. A unit that names a secret that doesn't exist doesn't start (`no such secret`). The keys stay the same, so nobody is signed out and no push subscription ends.

To go back to an older release afterwards, keep the new units and change only the tag in their `Image=` lines: older images read the same variables, which the `Secret=` lines set. Your old unit files have no `Secret=` lines for these keys, so with them the backend starts with the keys empty and refuses to: put the values back in `pletyvo.env` first. This prints one, and the same with the others' names prints theirs:

```bash
podman secret inspect --showsecret --format '{{.SecretData}}' pletyvo-jwt-access-key
```

The new units also take the web app off `pletyvo.network`, give Postgres a minute to stop cleanly, and restart a backend that fails its health check. `diff` shows them all.

Open tabs and installed apps move to the new web app by themselves, without anyone reloading ([what people see](./operations.md#upgrading)). The upgrade to the release that brings this is the exception: tabs and apps opened before it need reloading or reopening by hand, and move by themselves on later upgrades.

## Logs, bans and backups

```bash
journalctl --user -u pletyvo-backend -f -o cat
journalctl --user -u pletyvo-worker -f -o cat

# Current bans, lifting one, and what CrowdSec has read and recognised
podman exec pletyvo-crowdsec cscli decisions list
podman exec pletyvo-crowdsec cscli decisions delete --ip 203.0.113.7
podman exec pletyvo-crowdsec cscli metrics

podman exec -i pletyvo-postgres pg_dump -U pletyvo -Fc pletyvo > pletyvo.dump
```

Back up what [Operations](./operations.md#backups) lists (the database, the `pletyvo-media` volume and `pletyvo.env`), and the secrets, which are only in Podman's: the database password, the Web Push key if you set one (a new one ends every browser's subscription), and hCaptcha's secret if you set one (or copy it again from hCaptcha's dashboard). The access token key can be made anew: a new one only has the apps fetch fresh access tokens with their sign-in.

```bash
podman volume export pletyvo-media > media.tar
podman secret inspect --showsecret --format '{{.SecretData}}' pletyvo-db-password
podman secret inspect --showsecret --format '{{.SecretData}}' pletyvo-vapid-private-key
podman secret inspect --showsecret --format '{{.SecretData}}' pletyvo-hcaptcha-secret
```

To connect the server to the [CrowdSec console](./caddy-crowdsec.md#the-crowdsec-console-optional) (optional), enroll with the key it gives you, accept the server there, and only then restart CrowdSec:

```bash
podman exec pletyvo-crowdsec cscli console enroll <key>
# accept the server in the console, then:
systemctl --user restart pletyvo-crowdsec
```

To change the bouncer key, replace the secret, remove CrowdSec's old registration and restart both (as in [Changing the bouncer key](./caddy-crowdsec.md#changing-the-bouncer-key)):

```bash
openssl rand -hex 32 | podman secret create --replace pletyvo-crowdsec-bouncer-key -
podman exec pletyvo-crowdsec cscli bouncers delete caddy
systemctl --user restart pletyvo-crowdsec pletyvo-caddy
```
