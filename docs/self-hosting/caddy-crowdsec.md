# Caddy and CrowdSec

The Compose setup (and the [Podman one](./podman.md)) comes with its own front door:

- **[Caddy](https://caddyserver.com/)** answers on ports 80 and 443, gets a Let's Encrypt certificate for `INSTANCE_DOMAIN` and renews it on its own, sends plain HTTP to HTTPS, and passes each request to the backend or the web app as the [reverse proxy page](./reverse-proxy.md) describes.
- **[CrowdSec](https://www.crowdsec.net/)** reads Caddy's access log, recognises scanners, crawlers and attack attempts, and bans their addresses for a few hours. A module built into Caddy (the *bouncer*) then answers those addresses with `403 Forbidden`.

They are the `proxy` profile of `compose.yaml`, which `COMPOSE_PROFILES=proxy` in `.env` turns on. To use your own reverse proxy instead, remove that line and follow [Reverse proxy](./reverse-proxy.md).

## The certificate

There is nothing to do beyond the settings below. When Caddy starts, it asks Let's Encrypt for a certificate for `INSTANCE_DOMAIN`, proves the domain is yours on port 80 or 443, and renews the certificate well before it runs out. The certificate and the Let's Encrypt account are kept in the `caddy-data` volume.

For that, before the first start:

- `INSTANCE_DOMAIN` points at the server (an `A` or `AAAA` record), and
- ports 80 and 443 reach the server from the internet.

If that isn't so yet, Caddy keeps trying and says why in its log (`docker compose logs caddy`).

## Settings

In `apps/backend/deploy/.env`:

| Setting | What it does |
| --- | --- |
| `INSTANCE_DOMAIN` | The domain Caddy serves and gets the certificate for. The backend reads the same line, so keep it in `.env` and don't also set it in your shell: Compose would give Caddy the shell's value. |
| `ACME_EMAIL` | Your address for the Let's Encrypt account behind the certificate. Required with the `proxy` profile: without it Caddy doesn't start. |
| `CROWDSEC_BOUNCER_KEY` | The key Caddy's bouncer uses with CrowdSec. Any random string: `openssl rand -hex 32`. Required with the `proxy` profile: without it CrowdSec never reports healthy and Caddy doesn't start. |
| `HTTP_PORT`, `HTTPS_PORT` | The ports Caddy listens on. 80 and 443 by default; Let's Encrypt still checks the domain on 80 or 443 from outside. |
| `CROWDSEC_COLLECTIONS` | What CrowdSec installs from [its hub](https://app.crowdsec.net/hub): `crowdsecurity/caddy` (the log parser and the generic HTTP scenarios) and `crowdsecurity/whitelist-good-actors` (search engines and CDNs aren't banned). |
| `CROWDSEC_DISABLE_ONLINE_API` | `true` by default: CrowdSec stays off its central API and shares nothing. `false` turns it on, which adds the community blocklist and reports the addresses that attacked you. See [CrowdSec's central API](#crowdsec-s-central-api). |
| `ACCESS_LOG_MAX_MB` | Caddy's access log, which holds visitors' addresses (but not requests for pictures), moves to a new file once it is this big (100 MB by default). One older file is kept, for a week at most. |

Caddy's own settings are in `caddy/Caddyfile`. While you try things out, you can add `acme_ca https://acme-staging-v02.api.letsencrypt.org/directory` to its first block to use Let's Encrypt's staging server and stay clear of its rate limits (browsers then warn about the certificate).

## CrowdSec's central API

By default CrowdSec stays off its central API (`CROWDSEC_DISABLE_ONLINE_API=true`): it bans only on what this server sees, and shares nothing. One lookup still leaves the server: for each address that sets off a scenario, `crowdsecurity/whitelist-good-actors` asks this server's DNS resolver for the address's name, to recognise search engines.

Turning the central API on is your choice, and gives two things:

- Bans also come from CrowdSec's **community blocklist**: addresses that other CrowdSec installations saw attacking, banned here before they try anything.
- In exchange, CrowdSec reports what it detects here: the attacking address, the scenario it set off and when. Not your logs, and not requests that set nothing off.

To turn it on:

1. Set `CROWDSEC_DISABLE_ONLINE_API=false` in `.env` (with Podman: `DISABLE_ONLINE_API=false` in `pletyvo-crowdsec.container`).
2. Restart CrowdSec: `docker compose up -d crowdsec` (with Podman: `systemctl --user daemon-reload`, then `systemctl --user restart pletyvo-crowdsec`). On first start with the API on, CrowdSec registers with it by itself.
3. Check that it reaches the API:

   ```bash
   docker compose exec crowdsec cscli capi status
   ```

   After a while, `cscli metrics` also counts bans from the origin `CAPI`, and `cscli decisions list --all` lists them.

To turn it off again, set it back to `true` and restart CrowdSec the same way.

### The CrowdSec console (optional)

The [CrowdSec console](https://app.crowdsec.net/) shows this server's alerts and bans on a web page, and lets you subscribe to more blocklists. Nothing needs it. To connect the server, create an account there and copy the enrollment key it gives you. Then enroll, accept the server in the console, and only then restart CrowdSec, which starts syncing with the console at startup:

```bash
docker compose exec crowdsec cscli console enroll <key>
# accept the server in the console, then:
docker compose restart crowdsec
```

Enrolling needs the central API on (see above), and also shares the bans you add by hand (`cscli decisions add`). To stop that, run `docker compose exec crowdsec cscli console disable manual`, then restart CrowdSec again.

## The Caddy image

The stock Caddy image has no plugins, so the bouncer is built in: `caddy/Dockerfile`. Each Pletyvo release publishes it as `ghcr.io/pletyvo-social/pletyvo-caddy`, at the same version as the backend. If the image isn't there yet (before the first release that has it, or on a fork), `docker compose up` builds it on the server, which takes a few minutes the first time. To build it yourself:

```bash
docker compose build caddy
```

## Federation is never blocked

Other servers deliver activities and fetch profiles and posts in bursts, and they ask for objects that were deleted here, which answer `404` or `410`. To CrowdSec that looks like crawling and probing. If such a server were banned, every delivery from it would be refused, and its people would stop seeing yours. So:

- Requests for ActivityPub, WebFinger and NodeInfo (`/inbox`, `/users/*`, `/groups/*`, `/personas/*`, `/posts/*`, `/.well-known/webfinger`, `/.well-known/nodeinfo`, `/nodeinfo/*`), and what other Pletyvo servers ask for encrypted messages, for their people in groups and group chats here and for people here (`/e2ee/*`, `/group-members-api/*`, `/group-chats-api/*`, `/people-api/*`), go straight to the backend, without the bouncer. They are answered whatever list an address is on.
- CrowdSec leaves those requests out of its detection (`crowdsec/federation-whitelist.yaml`), and Caddy doesn't log requests for pictures (`/media/*` and `/api/v1/stickers/*/image`) at all: their paths are the links to the files. Fetching many of either never gets anyone banned.
- Everything else (the web app, `/api/*`, `/media/*`) goes through the bouncer.

The backend still checks every delivery's signature and applies its own rate limits.

If CrowdSec stops or can't be reached, Caddy lets requests through rather than take the instance down. Bans that Caddy already received stay in force, though, even past their end time, because Caddy drops a ban only when CrowdSec says it has ended. Such an address keeps getting 403 until CrowdSec is back, or until Caddy restarts.

## Checking and undoing bans

```bash
cd apps/backend/deploy

# Current bans
docker compose exec crowdsec cscli decisions list

# Lift one
docker compose exec crowdsec cscli decisions delete --ip 203.0.113.7

# What CrowdSec has read and recognised
docker compose exec crowdsec cscli metrics

# Caddy's bouncer, and when it last fetched the list
docker compose exec crowdsec cscli bouncers list
```

Addresses on your own private networks (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16) are never banned.

## Changing the bouncer key

CrowdSec registers Caddy's key on its first start and keeps it in the `crowdsec-config` volume, so a new `CROWDSEC_BOUNCER_KEY` in `.env` isn't picked up by itself: CrowdSec stops reporting healthy, because it doesn't accept the new key. Stop both containers, remove the old registration, then start them again. Stopping CrowdSec first keeps it from registering the old key once more in between:

```bash
docker compose stop caddy crowdsec
docker compose run --rm --no-deps --entrypoint cscli crowdsec bouncers delete caddy
docker compose up -d crowdsec caddy
```

## Things to know

- **CrowdSec needs the visitor's real address.** Caddy sees it when it receives connections directly: with Docker Engine as usual, or with [Podman](./podman.md) on the host's network. Don't put the instance behind a proxying CDN (such as Cloudflare with the orange cloud): every visitor would then arrive from the CDN's addresses, and a ban would block the CDN.
- **HTTP/3** is on: open UDP port 443 too.
- **Visitors' own `X-Forwarded-For` is ignored.** Caddy sends the backend the address the connection came from, so the default `TRUST_PROXY` fits.

## Logs

```bash
docker compose logs -f caddy
docker compose logs -f crowdsec
```
