# Running your own server

Anyone can run a Pletyvo server (an *instance*) for themselves, a family, a town or a community. People on different instances can be friends, read and comment on each other's posts, and send each other encrypted messages. They can also reach Mastodon and other ActivityPub servers, whose people can follow a public group here.

::: warning Early development
Pletyvo is under active development. Public servers already run ([the list](https://pletyvo.social/servers)), but each release can still change how an instance is set up. These pages describe how it is set up now, and they change with it.
:::

## What an instance is made of

| Part | What it does | Where it comes from |
| --- | --- | --- |
| Backend | The API the web app talks to, ActivityPub federation, uploaded pictures and the files of messages, and the background work | `ghcr.io/pletyvo-social/pletyvo-backend` |
| Workers (optional) | The background work in containers of their own: deliveries to other servers, Web Push, emails, photos and videos of posts, copies of pictures from other servers, cleanups ([Docker](./docker.md#a-worker-beside-the-backend), [Podman](./podman.md#a-worker-beside-the-backend)) | The backend's image |
| Web app | What people open in the browser | `ghcr.io/pletyvo-social/pletyvo-frontend` |
| PostgreSQL 18 | Accounts, profiles, posts, groups, follows, encrypted messages, the actors' keys, and what other servers are still to be told | The official `postgres` image |
| Redis 8 | Federation's cache and its queue of activities to deliver, and the queues of Web Push, emails and pictures to copy from other servers | The official `redis` image |
| Caddy | HTTPS with a certificate it gets and renews on its own, and splitting requests between the backend and the web app | `pletyvo-caddy`, Caddy with CrowdSec's bouncer, published with each release; or a reverse proxy of your own (nginx or any other) |
| CrowdSec | Bans addresses that scan or attack the instance, never other servers' federation requests | The official `crowdsecurity/crowdsec` image |

Pictures, videos and the encrypted files of messages are stored on a Docker volume, or in any S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, Backblaze B2): see [Media storage](./media-storage.md).

## What you need

- A Linux server with Docker Engine and Docker Compose v2, or with Podman 4.9 or newer and systemd. Start with 1 CPU and 2 GB of memory; converting videos goes faster with more CPUs.
- A domain name pointing at the server, with ports 80 and 443 open (and UDP 443 for HTTP/3). Federation only works over HTTPS.
- About ten minutes.

::: danger Choose the domain once
People's addresses are built from the domain (`@olena@social.example.org`), and other servers remember them. Once anyone outside has seen your instance, changing the domain breaks every follow and every link. Pick the one you'll keep.
:::

## Next steps

1. [Install with Docker Compose](./docker.md), or [with Podman Quadlets](./podman.md)
2. [Caddy and CrowdSec](./caddy-crowdsec.md), or [your own reverse proxy](./reverse-proxy.md)
3. [Configuration reference](./configuration.md)
4. [Upgrades, backups and logs](./operations.md)
