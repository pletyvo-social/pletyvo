# Pletyvo backend

NestJS API and ActivityPub server of Pletyvo. Licensed under AGPL-3.0-only.

## Development

```bash
pnpm install
cp .env.example .env   # then fill in the empty values
pnpm db:up             # Postgres and Redis from compose-dev.yaml
pnpm start:dev
```

## Tests and lint

```bash
pnpm lint
pnpm test        # unit tests
pnpm test:e2e    # e2e tests (need the database from `pnpm db:up`)
```
