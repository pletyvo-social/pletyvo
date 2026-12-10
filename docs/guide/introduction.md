# Introduction

Pletyvo (Ukrainian *плетиво*, "weave") is a social network built around people and communities: a profile with a wall friends can write on, posts, and groups. It is **federated**: anyone can run a server (an *instance*), and instances talk to each other and to the rest of the fediverse over ActivityPub.

These pages are for people who work on Pletyvo's code. If you want to run an instance, see [Running your own server](/self-hosting/).

::: warning Early development
The backend's first version is being built now and the web app still runs on mock data. These docs are published with each release and describe the newest one; pick another release in the version menu.
:::

## Principles that shape the code

- **Federated by design.** Every person and group is an ActivityPub *actor* with a permanent public address. Local and remote actors live in the same table, so the rest of the code doesn't care which server someone is on.
- **Privacy first.** No trackers, third-party telemetry, CDNs or Google Fonts, in either app or in their dependencies. Activity logs carry ids only, never emails, names or post text.
- **Calm.** The feed is chronological. There is no ranking algorithm to tune.
- **Bilingual.** Every string a person sees, in the web app or in an API error, exists in English and Ukrainian.
- **Installable.** The web app is a PWA: it installs on phones and computers and its shell works offline.

## The repository

A pnpm monorepo:

| Path | What it is |
| --- | --- |
| `apps/frontend` | The web app: React, TypeScript, Vite, React Router, i18next, vite-plugin-pwa |
| `apps/backend` | The API and the ActivityPub server: NestJS, TypeORM, PostgreSQL, Redis, Fedify |
| `docs` | This site (VitePress) |
| `.github/workflows` | CI for each app, and the deployment of these docs |

## Tech stack

**Backend.** NestJS (ESM only), with Nest's first-party packages wherever one exists: `@nestjs/typeorm` with PostgreSQL 18, `@nestjs/authentication` and `@nestjs/authorization`, `@nestjs/config`, `@nestjs/i18n`, `@nestjs/throttler`, `@nestjs/storage` for media, `@nestjs/event-emitter`, `@nestjs/schedule` and `@nestjs/swagger`. Input is validated with Zod everywhere. Federation (ActivityPub, WebFinger, NodeInfo) is handled by [Fedify](https://fedify.dev), with its cache and delivery queue in Redis 8. Tests run on Vitest.

**Frontend.** React 19 and Vite, React Router, i18next with typed keys, colours only through CSS variables (`--color-*`), self-hosted Inter and Comfortaa fonts, and vite-plugin-pwa (Workbox) for the manifest and service worker.

## Getting started

You need Node.js (the version in `.nvmrc`), pnpm (the version in `package.json`'s `packageManager`; `corepack enable` sets it up) and Docker for Postgres and Redis.

```sh
pnpm install

# web app at http://localhost:5173 (mock data for now)
pnpm --filter frontend dev

# backend at http://localhost:3000
cd apps/backend
cp .env.example .env   # then fill in the empty values
pnpm db:up             # Postgres and Redis from compose-dev.yaml
pnpm start:dev

# these docs (VitePress prints the address)
pnpm --filter docs docs:dev
```

## Checks before a pull request

| App | Commands |
| --- | --- |
| Backend | `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` (needs `pnpm db:up`), and `pnpm openapi` after changing a route |
| Frontend | `pnpm lint`, `pnpm typecheck`, `pnpm build` |
| Docs | `pnpm --filter docs docs:build` (fails on dead links) |

The backend's own rules for contributors and coding agents are in [`apps/backend/AGENTS.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/AGENTS.md). The short version: validation is Zod, the schema changes only through hand-written migrations, ids are UUIDv7, every new environment variable is documented in three places at once, and every API route is described by `@ApiRoute()` so the OpenAPI file and the guards can't disagree.

## Where to go next

- [Module architecture](./architecture.md): how the backend is split into modules and how a request and a federated post travel through them.
- [Database schema](./database.md): the tables, how they relate, and the rules behind them.
- The HTTP API: [`apps/backend/docs/openapi.yaml`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/openapi.yaml).
- Federated addresses and keys: [`apps/backend/docs/urls.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md).
