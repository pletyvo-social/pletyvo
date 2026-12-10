# Pletyvo backend

NestJS API and ActivityPub server of Pletyvo. Licensed under AGPL-3.0-only.

## Development

```bash
pnpm install
cp .env.example .env   # then fill in the empty values
pnpm db:up             # Postgres and Redis from compose-dev.yaml
pnpm start:dev
```

## Configuration

Environment variables, from `.env` in development (copy `.env.example`). `src/config/env.schema.ts` checks them with Zod on startup; with a missing or malformed value the app exits and names each problem. `KEY=` with nothing after it is the same as leaving the variable out. Durations are `<number><ms|s|m|h|d>`, such as `15m` or `7d`.

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `production` or `test`. Production logs JSON and requires https. |
| `PORT` | `3000` | Port the HTTP server listens on. |
| `DB_HOST` | required | Postgres host. |
| `DB_PORT` | `5432` | Postgres port. |
| `DB_USER` | required | Postgres user. |
| `DB_PASSWORD` | required | Postgres password. |
| `DB_NAME` | required | Postgres database. |
| `DB_SSL` | `false` | TLS to Postgres: set `true` when the database is reached over a network you don't control. |
| `INSTANCE_DOMAIN` | required | The host federated addresses use (`@name@INSTANCE_DOMAIN`). Never change it once the instance federates. |
| `INSTANCE_URL` | required | Public origin of the instance. Its host must equal `INSTANCE_DOMAIN`; https in production. Over https the refresh cookie is `__Secure-rt` with Secure, over http `rt`. |
| `INSTANCE_NAME` | required | Name of the instance, shown to people and other servers. |
| `JWT_ACCESS_KEY` | required | HS256 key that signs access tokens, at least 32 bytes: `openssl rand -base64 32`. Never commit one. A new key voids the access tokens issued so far; clients get fresh ones with their refresh cookie. |
| `ACCESS_TOKEN_TTL` | `15m` | Lifetime of an access token. |
| `REFRESH_TOKEN_TTL` | `7d` | Lifetime of one refresh token; every refresh replaces it. |
| `REFRESH_FAMILY_TTL` | `30d` | Lifetime of a sign-in, however often it refreshes. Then the user signs in again. |
| `FRONTEND_ORIGIN` | required | Origin of the web app: the only one CORS allows (with credentials), and, with `INSTANCE_URL`, the only one that may use the refresh cookie. It must be on the same site as `INSTANCE_URL` (`app.example.org` and `example.org`), or browsers won't send that SameSite=Strict cookie. |
| `TRUST_PROXY` | none | The reverse proxies in front of the app, whose `X-Forwarded-For` then gives the client's address (rate limits count per address): how many there are (`1`), or their addresses, subnets and `loopback`/`linklocal`/`uniquelocal`, comma-separated. Leave it unset when clients connect directly: then anyone could forge the header. |
| `MEDIA_DIR` | `./var/media` | Where uploaded media is stored. |
| `DEFAULT_LOCALE` | `uk` | Language (`en` or `uk`) for requests that ask for none of them. |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_URL` | | Not read yet: kept for the queues and cache to come. |

The TypeORM CLI (`pnpm migration:run`, ...) and the test setup read only `NODE_ENV` and `DB_*` (`dbEnvSchema`), so migrations run without the app's secrets.

## API

The HTTP API is described in [docs/openapi.yaml](docs/openapi.yaml) (OpenAPI 3.0), generated from the controllers and their Zod schemas. After changing a route or what it answers, run `pnpm openapi` and commit the file: `pnpm test:e2e` fails while it is out of date.

## Tests and lint

```bash
pnpm lint
pnpm test        # unit tests
pnpm test:e2e    # e2e tests (need the database from `pnpm db:up`)
```
