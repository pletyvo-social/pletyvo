# Running your own server

Anyone can run a Pletyvo server (an *instance*) for themselves, a family, a town or a community. People on different instances can follow each other, join each other's groups and read each other's walls, and they can also reach Mastodon and other ActivityPub servers.

::: warning Early development
Pletyvo isn't ready for real communities yet: the backend's first version is still being built, and the web app still shows sample data. These pages describe how an instance is set up now, and they change with it.
:::

## What an instance is made of

| Part | What it does | Where it comes from |
| --- | --- | --- |
| Backend | The API the web app talks to, ActivityPub federation, and uploaded pictures | `ghcr.io/pletyvo-social/pletyvo-backend` |
| Web app | What people open in the browser | `ghcr.io/pletyvo-social/pletyvo-frontend` |
| PostgreSQL 18 | Accounts, profiles, posts, groups, follows, the actors' keys | The official `postgres` image |
| Redis 8 | Federation's cache and its queue of activities to deliver | The official `redis` image |
| Reverse proxy | HTTPS, and splitting requests between the backend and the web app | Caddy, nginx or any other |

Pictures are stored on a Docker volume, or in any S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, Backblaze B2): see [Media storage](./media-storage.md).

## What you need

- A Linux server with Docker Engine and Docker Compose v2. Start with 1 CPU and 2 GB of memory.
- A domain name pointing at the server, with ports 80 and 443 open. Federation only works over HTTPS.
- About ten minutes.

::: danger Choose the domain once
People's addresses are built from the domain (`@olena@social.example.org`), and other servers remember them. Once anyone outside has seen your instance, changing the domain breaks every follow and every link. Pick the one you'll keep.
:::

## Next steps

1. [Install with Docker Compose](./docker.md)
2. [Put a reverse proxy in front](./reverse-proxy.md)
3. [Configuration reference](./configuration.md)
4. [Upgrades, backups and logs](./operations.md)
