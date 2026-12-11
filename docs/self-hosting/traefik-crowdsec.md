# Traefik and CrowdSec

The Compose setup (and the [Podman one](./podman.md)) comes with its own front door:

- **[Traefik](https://traefik.io/traefik/)** answers on ports 80 and 443, gets and renews a Let's Encrypt certificate for `INSTANCE_DOMAIN`, sends plain HTTP to HTTPS, and passes each request to the backend or the web app as the [reverse proxy page](./reverse-proxy.md) describes.
- **[CrowdSec](https://www.crowdsec.net/)** reads Traefik's access log, recognises scanners, crawlers and attack attempts, and bans their addresses for a few hours. A plugin in Traefik (the *bouncer*) then answers those addresses with `403 Forbidden`.

They are the `proxy` profile of `compose.yaml`, which `COMPOSE_PROFILES=proxy` in `.env` turns on. To use your own reverse proxy instead, remove that line and follow [Reverse proxy](./reverse-proxy.md).

## Settings

In `apps/backend/deploy/.env`:

| Setting | What it does |
| --- | --- |
| `INSTANCE_DOMAIN` | The domain Traefik serves and gets the certificate for. It must point at the server, with ports 80 and 443 open: Let's Encrypt checks it on port 80. |
| `CROWDSEC_BOUNCER_KEY` | The key Traefik's bouncer uses with CrowdSec. Any random string: `openssl rand -hex 32`. Required with the `proxy` profile: without it CrowdSec never reports healthy and Traefik doesn't start. |
| `HTTP_PORT`, `HTTPS_PORT` | The ports Traefik listens on. 80 and 443 by default. |
| `CROWDSEC_COLLECTIONS` | What CrowdSec installs from [its hub](https://app.crowdsec.net/hub): `crowdsecurity/traefik` (the log parser and the generic HTTP scenarios) and `crowdsecurity/whitelist-good-actors` (search engines and CDNs aren't banned). |
| `CROWDSEC_DISABLE_ONLINE_API` | `true` by default: CrowdSec bans only on what this server sees, and sends nothing about your visitors anywhere. `false` adds its community blocklist of known attackers, and in exchange reports the addresses that attacked you to CrowdSec's central API. |
| `TRAEFIK_LOG_MAX_MB` | Traefik's access log, which holds visitors' addresses, is emptied once it is this big (100 MB by default). The limit is on size only: on a quiet instance the log can cover weeks or months. |

Traefik's own settings are in `traefik/traefik.yaml` (entry points, Let's Encrypt, the access log) and `traefik/dynamic.yaml` (the routes). While you try things out, uncomment `caServer` in `traefik.yaml` to use Let's Encrypt's staging server and stay clear of its rate limits.

## Federation is never blocked

Other servers deliver activities and fetch profiles and posts in bursts, and they ask for objects that were deleted here, which answer `404` or `410`. To CrowdSec that looks like crawling and probing. If such a server were banned, every delivery from it would be refused, and its people would stop seeing yours. So:

- Requests for ActivityPub, WebFinger and NodeInfo (`/inbox`, `/users/*`, `/groups/*`, `/posts/*`, `/.well-known/webfinger`, `/.well-known/nodeinfo`, `/nodeinfo/*`) go through a router of their own in Traefik, without the bouncer. They are answered whatever list an address is on.
- CrowdSec leaves those requests, and requests for pictures (`/media/*`), out of its detection (`crowdsec/federation-whitelist.yaml`). Fetching many of them never gets anyone banned.
- Everything else (the web app, `/api/*`, `/media/*`) goes through the bouncer.

The backend still checks every delivery's signature and applies its own rate limits.

If CrowdSec stops or can't be reached, Traefik lets requests through rather than take the instance down.

## Checking and undoing bans

```bash
cd apps/backend/deploy

# Current bans
docker compose exec crowdsec cscli decisions list

# Lift one
docker compose exec crowdsec cscli decisions delete --ip 203.0.113.7

# What CrowdSec has read and recognised
docker compose exec crowdsec cscli metrics
```

Addresses on your own private networks (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16) are never banned.

## Changing the bouncer key

CrowdSec registers Traefik's key on its first start and keeps it in the `crowdsec-config` volume, so a new `CROWDSEC_BOUNCER_KEY` in `.env` isn't picked up by itself: CrowdSec stops reporting healthy, because it doesn't accept the new key. Remove the old registration, then recreate both containers:

```bash
docker compose exec crowdsec cscli bouncers delete traefik
docker compose up -d --force-recreate crowdsec traefik
```

## Things to know

- **Traefik downloads the bouncer plugin from `plugins.traefik.io` each time it starts.** If that fails, Traefik stops and is started again until the download works; until then the instance can't be reached. `docker compose logs traefik` says so.
- **CrowdSec needs the visitor's real address.** Traefik sees it when it receives connections directly: with Docker Engine as usual, or with [Podman](./podman.md) on the host's network. Don't put the instance behind a proxying CDN (such as Cloudflare with the orange cloud): every visitor would then arrive from the CDN's addresses, and a ban would block the CDN.
- **HTTP/3** is on: open UDP port 443 too.

## Logs

```bash
docker compose logs -f traefik
docker compose logs -f crowdsec
```
