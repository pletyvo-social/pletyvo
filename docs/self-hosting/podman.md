# Install with Podman Quadlets

Instead of Docker Compose, the instance can run as rootless [Podman](https://podman.io/) containers that systemd starts and restarts: [Quadlet](https://docs.podman.io/en/latest/markdown/podman-systemd.unit.5.html) units, in `apps/backend/deploy/quadlet/`. They run the same containers as `compose.yaml`, [Traefik and CrowdSec](./traefik-crowdsec.md) included, under an ordinary user.

| Unit | What it runs |
| --- | --- |
| `pletyvo.network` | The network the containers talk over, by container name |
| `pletyvo-postgres.container`, `pletyvo-redis.container` | The database and Redis |
| `pletyvo-migrate.container` | The migrations, once Postgres is ready; the backend starts only after they succeed |
| `pletyvo-backend.container`, `pletyvo-web.container` | The backend and the web app, published on `127.0.0.1:3000` and `127.0.0.1:8080` |
| `pletyvo-crowdsec.container` | CrowdSec, its API on `127.0.0.1:8081` |
| `pletyvo-traefik.container` | Traefik, on the host's network |
| `pletyvo-traefik-log-trim.container` | Keeps Traefik's access log small |

Traefik runs on the host's network because a rootless container on a Podman network sees every visitor as the same internal address, and CrowdSec needs the real ones. It reads its routes from a file (`traefik/dynamic.yaml`), not from the Podman socket, so no container gets access to Podman itself.

## What you need

- Podman 4.9 or newer (5.x recommended), with systemd. Run everything below as the user that will own the instance, not as root.
- Rootless containers may not bind ports below 1024 unless the system allows it. As root, once:

  ```bash
  echo 'net.ipv4.ip_unprivileged_port_start=80' > /etc/sysctl.d/90-pletyvo.conf
  sysctl --system
  ```

  This lets every program on the machine, not only Traefik, use ports 80 to 1023. Run the instance on a server of its own, where nobody else starts programs.

- So the services keep running after you log out and start at boot. As root, once:

  ```bash
  loginctl enable-linger <user>
  ```

## 1. Copy the files

```bash
git clone https://github.com/pletyvo-social/pletyvo.git
cd pletyvo/apps/backend/deploy

mkdir -p ~/.config/containers/systemd/pletyvo ~/.config/pletyvo
cp quadlet/* ~/.config/containers/systemd/pletyvo/
cp -r traefik crowdsec ~/.config/pletyvo/
cp .env.example ~/.config/pletyvo/pletyvo.env
```

## 2. Fill in the settings

The database password and CrowdSec's key are Podman secrets, kept out of the settings file:

```bash
openssl rand -base64 24 | tr -d '\n' | podman secret create pletyvo-db-password -
openssl rand -hex 32 | tr -d '\n' | podman secret create pletyvo-crowdsec-bouncer-key -
```

Edit `~/.config/pletyvo/pletyvo.env` as in [Install with Docker Compose](./docker.md#_2-fill-in-the-settings), except:

- leave `DB_PASSWORD` and `CROWDSEC_BOUNCER_KEY` empty: the secrets above set them;
- `PLETYVO_VERSION`, `COMPOSE_PROFILES` and the port and CrowdSec settings below them are for Compose only.

Then, in `~/.config/containers/systemd/pletyvo/`:

- `pletyvo-traefik.container`: set `INSTANCE_DOMAIN=` to the same domain as in `pletyvo.env`.
- To stay on one release instead of `latest`, change the tag in the `Image=` lines of `pletyvo-backend.container`, `pletyvo-migrate.container` and `pletyvo-web.container`, the same in all three.

## 3. Start it

```bash
systemctl --user daemon-reload
systemctl --user start pletyvo-postgres pletyvo-redis pletyvo-backend pletyvo-web pletyvo-crowdsec pletyvo-traefik pletyvo-traefik-log-trim
```

The first start pulls the images, which takes a while. Starting `pletyvo-backend` runs `pletyvo-migrate` first. The units have an `[Install]` section, so they start again at boot.

Check that everything runs:

```bash
systemctl --user status 'pletyvo-*'
curl http://127.0.0.1:3000/api/v1/health
curl http://127.0.0.1:8080/healthz
```

Then register an account and look yourself up from outside, as in [Install with Docker Compose](./docker.md#_4-make-it-reachable).

To check what systemd makes of the units before starting them:

```bash
/usr/lib/systemd/system-generators/podman-system-generator --user --dryrun
```

## Upgrading

```bash
podman pull ghcr.io/pletyvo-social/pletyvo-backend:latest ghcr.io/pletyvo-social/pletyvo-frontend:latest
systemctl --user daemon-reload
systemctl --user restart pletyvo-migrate pletyvo-backend pletyvo-web
```

Restarting `pletyvo-migrate` stops the backend, applies the new release's migrations, then starts the backend on the new release. If a migration fails, the backend stays stopped: `journalctl --user -u pletyvo-migrate` says why. Fix the cause (or pin the previous release in the `Image=` lines and pull it), then run the same three commands again. `daemon-reload` is what makes systemd use edited `Image=` lines. Don't enable `podman auto-update` for these units: it would restart the backend without its migrations.

## Logs, bans and backups

```bash
journalctl --user -u pletyvo-backend -f
podman exec pletyvo-crowdsec cscli decisions list
podman exec -i pletyvo-postgres pg_dump -U pletyvo -Fc pletyvo > pletyvo.dump
```

Back up what [Operations](./operations.md#backups) lists (the database, the `pletyvo-media` volume and `pletyvo.env`), and the database password, which is only in Podman's secrets:

```bash
podman volume export pletyvo-media > media.tar
podman secret inspect --showsecret --format '{{.SecretData}}' pletyvo-db-password
```

To change the bouncer key, replace the secret, remove CrowdSec's old registration and restart both (as in [Changing the bouncer key](./traefik-crowdsec.md#changing-the-bouncer-key)):

```bash
openssl rand -hex 32 | podman secret create --replace pletyvo-crowdsec-bouncer-key -
podman exec pletyvo-crowdsec cscli bouncers delete traefik
systemctl --user restart pletyvo-crowdsec pletyvo-traefik
```
