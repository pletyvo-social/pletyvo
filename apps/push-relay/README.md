# Push relay

Passes notifications on from Pletyvo servers to iPhones with the Pletyvo app, without being able to read them. A small Node service with no database. Licensed under AGPL-3.0-only.

**A Pletyvo server doesn't need a relay of its own.** Every server uses the one of the app's publisher, `https://push.pletyvo.social`, by itself ([configuration](../../docs/self-hosting/configuration.md#push-notifications)). You need one only for a phone app that you publish yourself, and to work on this one.

## Why there is a relay

Apple takes the notifications of an app only from its publisher, who proves it with a key. If every server had that key, each could write to every phone with the app. So servers send to the relay, and only the relay has the key. Browsers and Android phones don't need it: their push services take notifications from any server.

## How it works

1. The app asks the relay for an address. It gives Apple's token for the app on this phone, and the public push key of the person's server.
2. The relay seals both in the address it answers with (AES-256-GCM, under `RELAY_KEY`). It stores nothing.
3. The app gives the address to the server, which uses it as it would a browser's: it sends a Web Push ([RFC 8030](https://www.rfc-editor.org/rfc/rfc8030)), encrypted for this phone ([RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)) and signed with the server's key ([RFC 8292](https://www.rfc-editor.org/rfc/rfc8292)).
4. The relay opens the address, checks that the push is signed by the server the address was made for, and hands the encrypted bytes to Apple.
5. The app decrypts them on the phone. Until it has, and when it can't, there is only a general line: a new notification.

## What it sees and keeps

It sees which server (its public key and IP address) sends to which phone (Apple's token), when, how large the push is, whether it is urgent, and which push replaces an older one. The phone's own IP address it sees only when the app asks for an address. It doesn't see who a notification is for, who it is about or what it says.

It keeps none of this. There is no database and it writes no files. In memory it counts the pushes to each phone within a minute. The log has Apple's refusals and the relay's own failures, never a phone, an address or a server.

## Requests

| Request | Answer |
| --- | --- |
| `POST /v1/addresses` with JSON: `deviceToken` (Apple's, in hex), `serverKey` (`push.publicKey` of the server's `GET /api/v1/instance`), `sandbox` (`true` for a development build of the app) | `201` with `{ "endpoint": "https://push.pletyvo.social/p/..." }`, another one each time; `400` for anything missing or malformed |
| `POST /p/<address>`: a Web Push with `TTL` and `Content-Encoding: aes128gcm`, and `Topic` and `Urgency` if wanted | See below |
| `GET /health` | `200` while the relay runs |

What a push is answered with:

| Status | What it means |
| --- | --- |
| `201` | Apple took it. |
| `400` | Not a Web Push as above. |
| `403` | Not signed by the server the address was made for. |
| `404` | Not an address of this relay. |
| `410` | The app isn't on that phone any more. A Pletyvo server then forgets the address. |
| `413` | Larger than Apple takes: 2,982 bytes encrypted, 2,879 of text. |
| `429` | More than 60 to that phone in a minute; `Retry-After` says how long to wait. |
| `503` | Apple is busy or out of reach, or it refuses this relay (its key, for one). A Pletyvo server tries again later. |

## Settings

Environment variables, in development from `.env` (copy `.env.example`). When one is missing or malformed, the relay says which and doesn't start.

| Variable | Default | Description |
| --- | --- | --- |
| `PUBLIC_URL` | required | Where phones and servers reach the relay: `https://push.example.org`, with no path or trailing slash. Servers sign their pushes for this address, so it is the public one, not the proxy's way to the relay. Production servers take https only. |
| `PORT` | `8080` | Port it listens on. |
| `RELAY_KEY` | required | 32 bytes in base64 that seal the addresses: `openssl rand -base64 32`. Keep a copy. With another key, the addresses given before stop working, and phones get nothing until their app is opened again. |
| `APNS_KEY` | required | Apple's key for the app's notifications: the text of the `.p8` file, on one line with `\n` for its line breaks (`.env.example` has a command for it), or as it is. |
| `APNS_KEY_ID`, `APNS_TEAM_ID` | required | The key's id and the developer team's, 10 characters each. |
| `APNS_TOPIC` | `social.pletyvo.app` | The app's identifier. |
| `APNS_URL` | none | For tests only: a server that stands in for Apple's. |

## Running it

You need the developer account the app is published with, and a server with Docker that reaches `api.push.apple.com` and, for development builds of the app, `api.sandbox.push.apple.com` on port 443.

1. In the account, under [Keys](https://developer.apple.com/account/resources/authkeys/list), make a key with the Apple Push Notifications service turned on. As its environment choose *Sandbox & Production*, so that development builds get notifications too. The file can be downloaded only once.
2. Copy `compose.yaml` and `.env.example` to the server, the second one as `.env`, and fill it in. Two of the values are secrets: `chmod 600 .env`.
3. Start it with `docker compose up -d`. `docker compose ps` shows it `healthy`.
4. Put a reverse proxy with TLS in front of `127.0.0.1:8090`, then try `curl -i https://push.example.org/health`.

To upgrade: `docker compose pull && docker compose up -d`. Pushes that come meanwhile are sent again by the servers.

### The reverse proxy

- **No paths in its access log.** `/p/...` is a phone's address: a log of them says which phones got something, when, and from which server.
- **A limit on `/v1/addresses` for each sender.** Anyone can ask for addresses, for phones that don't exist too, and Apple disconnects a relay that sends to many of those. The relay itself doesn't know who asks: it sees only the proxy.

With nginx:

```nginx
limit_req_zone $binary_remote_addr zone=push_addresses:1m rate=10r/m;

server {
  listen 443 ssl;
  server_name push.example.org;
  ssl_certificate     /etc/letsencrypt/live/push.example.org/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/push.example.org/privkey.pem;

  access_log off;
  client_max_body_size 8k;

  location / {
    proxy_pass http://127.0.0.1:8090;
  }

  location = /v1/addresses {
    limit_req zone=push_addresses burst=20 nodelay;
    limit_req_status 429;
    proxy_pass http://127.0.0.1:8090;
  }
}
```

With Caddy, `reverse_proxy 127.0.0.1:8090` is enough to pass requests on, and it has no access log unless you add one. For the limit it needs a module, such as [caddy-ratelimit](https://github.com/mholt/caddy-ratelimit).

### What the log says

`docker compose logs relay`:

| Line | What to do |
| --- | --- |
| `Apple refused a push: 403 InvalidProviderToken` | `APNS_KEY`, `APNS_KEY_ID` and `APNS_TEAM_ID` don't belong together, or the key was revoked. |
| `Apple refused a push: 403 ExpiredProviderToken` | The server's clock is wrong. |
| `Apple refused a push: 403 BadEnvironmentKey...` | The key is for Apple's sandbox or for production only (step 1). |
| `Apple refused a push: 400 DeviceTokenNotForTopic` | `APNS_TOPIC` isn't the identifier of the app on that phone. |
| `Apple refused a push: 400 BadDeviceToken` | Nothing for a single one: an address was made for a phone that doesn't exist. |
| `Apple gave no answer to a push`, `The connection to Apple failed: ...` | Nothing if it passes. Otherwise see whether the server reaches Apple's hosts. |

## Development

```sh
pnpm --filter push-relay test        # also typecheck, lint
pnpm --filter push-relay start:dev   # http://localhost:8080, needs .env (copy .env.example)
```

A backend on the same computer uses it with `PUSH_RELAY_URL=http://localhost:8080`.

Node runs the TypeScript source as it is, so there is no build: relative imports end in `.ts`, and only syntax that can be stripped away is allowed (`erasableSyntaxOnly`). Zod is the one dependency at run time. The tests bring an Apple of their own (`src/test/fakeApns.ts`), which takes pushes over HTTP/2 as the real one does.
