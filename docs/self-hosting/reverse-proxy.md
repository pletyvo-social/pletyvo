# Reverse proxy

The Compose setup comes with Caddy already set up this way ([Caddy and CrowdSec](./caddy-crowdsec.md)), Let's Encrypt certificate included. This page is for running a reverse proxy of your own instead: remove `COMPOSE_PROFILES=proxy` from `.env`, so Compose leaves Caddy and CrowdSec out. If they are already running, stop and remove their containers too, so they free ports 80 and 443 (your data and their volumes stay):

```bash
docker compose --profile proxy rm --stop --force caddy crowdsec
```

With [Podman Quadlets](./podman.md), stop Caddy and CrowdSec and remove their units, so they don't start again at boot:

```bash
systemctl --user stop pletyvo-caddy pletyvo-crowdsec
rm ~/.config/containers/systemd/pletyvo/pletyvo-caddy.container ~/.config/containers/systemd/pletyvo/pletyvo-crowdsec.container
systemctl --user daemon-reload
```

The reverse proxy terminates HTTPS and sends each request either to the backend or to the web app. The backend answers these paths:

| Path | What it is |
| --- | --- |
| `/api/*` | The API the web app uses |
| `/media/*` | Uploaded pictures, when they aren't served from a bucket |
| `/.well-known/webfinger`, `/.well-known/nodeinfo`, `/nodeinfo/*` | How other servers find people and learn about the instance |
| `/users/*`, `/groups/*`, `/personas/*`, `/posts/*`, `/inbox` | ActivityPub: profiles, groups, group profiles (personas), posts and inboxes |
| `/e2ee/*` | What other Pletyvo servers ask for encrypted messages: key records, chat keys, files, and what was sent |
| `/group-members-api/*` | What other Pletyvo servers ask for their people in groups here: a group, its posts and members, joining, leaving, likes and comments |
| `/people-api/*` | What other Pletyvo servers ask in their people's name about people here: a profile, its posts, albums and pictures |
| `/group-chats-api/*` | What other Pletyvo servers ask for their people in encrypted group chats here: joining, leaving, messages, chat keys and files |

Everything else goes to the web app. When a browser opens `/users/olena`, the backend redirects it to the web app's page for her (`/u/olena`). Other servers asking for ActivityPub get her profile as JSON instead.

These things matter for any proxy:

- **Keep the `Host` header, and send `X-Forwarded-Proto`.** Other servers sign their requests, and the signature covers the host and the scheme. If the proxy rewrites `Host`, or the backend thinks the request came over plain HTTP, every delivery to your instance is refused.
- **Exclude `/media/*` and `/api/v1/stickers/*/image` from access logs.** These requests can associate a reader's IP address with a private picture or a sticker in an encrypted message. Apply the same exclusions to upstream access logs.
- **Allow 26 MB request bodies** on `/api/`, for picture uploads (10 MiB each) and encrypted files in messages (25 MiB each, sealed).
- **Pass live notifications on at once.** An open tab listens on `/api/v1/notifications/stream`, a Server-Sent Events stream that stays open for up to the access token's lifetime (`ACCESS_TOKEN_TTL`). The backend sends a comment line every 25 seconds, so idle timeouts of a minute or more are fine. The proxy must not buffer or compress it: nginx honours the `X-Accel-Buffering: no` header the backend sends (unless `proxy_ignore_headers` lists it), and Caddy passes `text/event-stream` on at once. Without that, the bell still catches up once a minute, just later.
- **Set `X-Forwarded-For` to the visitor's address**, and set `TRUST_PROXY` to match. The default in `deploy/.env.example`, `loopback,uniquelocal`, trusts a proxy on the same machine. Rate limits then count each visitor's real address. Replace the header rather than append to it: a visitor on a private network sends a forged `X-Forwarded-For` of their own, and the backend would trust an appended one past their private address. Caddy replaces it by default; nginx needs `$remote_addr`, as below. With more proxies in a chain, trust exactly their addresses (or their number) in `TRUST_PROXY`, and let only the first one set the header.
- **If you add a `Permissions-Policy` header, allow the camera and the microphone** for the app itself: `camera=(self), microphone=(self)`. People record video messages with them. A `Content-Security-Policy` of your own has to allow `blob:` in `img-src` and `media-src`: decrypted pictures and videos exist only in the page.

## Caddy

Caddy gets and renews TLS certificates on its own, and it keeps `Host` by default.

```caddy
social.example.org {
	@backend path /api/* /media/* /.well-known/webfinger /.well-known/nodeinfo /nodeinfo/* /users/* /groups/* /personas/* /posts/* /e2ee/* /group-members-api/* /people-api/* /group-chats-api/* /inbox
	handle @backend {
		reverse_proxy 127.0.0.1:3000
	}
	handle {
		# The web app
		reverse_proxy 127.0.0.1:8080
	}
}
```

## nginx

Use your usual certificate setup (for example certbot) for the `ssl_` lines.

```nginx
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name social.example.org;
    # ssl_certificate and ssl_certificate_key here

    location ~ ^/(api|media|nodeinfo|users|groups|personas|posts|e2ee|group-members-api|people-api|group-chats-api)/|^/inbox$|^/\.well-known/(webfinger|nodeinfo)$ {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        # The largest video (VIDEO_MAX_MB), with local media storage.
        client_max_body_size 101m;
    }

    location / {
        # The web app
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}

server {
    listen 80;
    listen [::]:80;
    server_name social.example.org;
    return 301 https://$host$request_uri;
}
```
