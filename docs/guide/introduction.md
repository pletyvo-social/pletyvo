# Introduction

Pletyvo (Ukrainian *плетиво*, "weave") is a social network built around people and communities: a profile with a wall friends can write on, posts, and groups. It is **federated**: anyone can run a server (an *instance*), and instances talk to each other and to the rest of the fediverse over ActivityPub.

These pages are for people who work on Pletyvo's code. If you want to run an instance, see [Running your own server](/self-hosting/).

::: warning Early development
Pletyvo is under active development. Public servers already run: see [the list](https://pletyvo.social/servers). These docs are published with each release and describe the newest one; pick another release in the version menu.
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
| `apps/backend` | The API and the ActivityPub server: NestJS, TypeORM, PostgreSQL, Redis, BullMQ, Fedify |
| `apps/mobile` | The iPhone and Android app (React Native, Expo), in the works |
| `apps/push-relay` | A small Node service that passes notifications on to the iPhone app; only the app's publisher runs it ([Push notifications](./architecture#push-notifications)) |
| `packages/core` | `@pletyvo/core`, the web app's logic without its pages: the server's data, the app's own state, encrypted messages on the device |
| `packages/api-client` | `@pletyvo/api-client`, the API's client: requests, the session, uploads, the live stream |
| `packages/types` | `@pletyvo/types`, what the API sends and takes |
| `packages/i18n` | `@pletyvo/i18n`, the interface's words in English and Ukrainian |
| `packages/e2ee` | `@pletyvo/e2ee`, the encryption of private messages, which runs on the device only; the backend uses it in its tests |
| `docs` | This site (VitePress) |
| `.github/workflows` | CI for each app, and the deployment of these docs |

## Tech stack

**Backend.** NestJS (ESM only), with Nest's first-party packages wherever one exists: `@nestjs/typeorm` with PostgreSQL 18, `@nestjs/authentication` and `@nestjs/authorization`, `@nestjs/config`, `@nestjs/i18n`, `@nestjs/throttler`, `@nestjs/storage` for media, `@nestjs/mail`, `@nestjs/event-emitter`, `@nestjs/schedule`, `@nestjs/bullmq` for Web Push, email and copies of pictures from other servers, `@nestjs/outbox` for what other servers are sent, `@nestjs/terminus` and `@nestjs/swagger`. Input is validated with Zod everywhere. Federation (ActivityPub, WebFinger, NodeInfo) is handled by [Fedify](https://fedify.dev), with its cache and delivery queue in Redis 8. Tests run on Vitest.

**Frontend.** React 19 and Vite, React Router, TanStack Query for the server's data and Zustand for the app's own state ([What the apps share](./architecture#what-the-apps-share)), i18next with typed keys, colours only through CSS variables (`--color-*`), self-hosted Inter and Comfortaa fonts, and vite-plugin-pwa (Workbox) for the manifest and service worker. Unit tests run on Vitest in jsdom.

**Encryption.** Private messages are encrypted and decrypted on the device, never on the server: `packages/e2ee` holds the post-quantum hybrids (ML-KEM-768 with X25519, Ed25519 with ML-DSA-65) and AES-256-GCM, built on [noble](https://paulmillr.com/noble/). Its byte formats are pinned by test vectors. What it protects is in [Encrypted messages](./encrypted-messages.md).

## Getting started

You need Node.js (the version in `.nvmrc`), pnpm (the version in `package.json`'s `packageManager`; `corepack enable` sets it up) and Docker for Postgres, Redis and Mailpit.

```sh
pnpm install

# web app at http://localhost:5173
pnpm --filter frontend dev

# backend at http://localhost:3000
cd apps/backend
cp .env.example .env   # then set JWT_ACCESS_KEY: openssl rand -base64 32
pnpm db:up             # Postgres, Redis and Mailpit from compose-dev.yaml
pnpm start:dev

# these docs (VitePress prints the address)
pnpm --filter docs docs:dev
```

`JWT_ACCESS_KEY` is the only value you must set. Leave the other empty ones empty: hCaptcha and Web Push turn on once their keys are set, and then need real ones, or sign-in and startup fail. Mailpit keeps every email the backend sends and shows it at `http://localhost:8025`. To run two servers that federate with each other, see [Two servers for development](./federation-dev.md).

## Checks before a pull request

Run each row's commands in its folder.

| Folder | Commands |
| --- | --- |
| `apps/backend` | `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` (needs `pnpm db:up`), and `pnpm openapi` after changing a route |
| `apps/frontend` | `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` |
| Each of `packages` | `pnpm lint`, `pnpm typecheck`, `pnpm test` (`types` has no tests; those of `e2ee` also check the stored vectors) |
| The repository's root | `pnpm --filter docs docs:build` for these docs (fails on dead links) |

The backend's own rules for contributors and coding agents are in [`apps/backend/AGENTS.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/AGENTS.md). The short version: validation is Zod, the schema changes only through hand-written migrations, ids are UUIDv7, every new environment variable is documented in three places at once, and every API route is described by `@ApiRoute()` so the OpenAPI file and the guards can't disagree.

## Where to go next

- [Module architecture](./architecture.md): how the backend is split into modules and how a request and a federated post travel through them.
- [Database schema](./database.md): the tables, how they relate, and the rules behind them.
- [How two servers talk](./federation.md): what servers say to each other when people become friends, post, like and comment.
- [Encrypted messages](./encrypted-messages.md): what the encryption of private messages protects, and what it doesn't.
- The HTTP API: [`apps/backend/docs/openapi.yaml`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/openapi.yaml).
- Federated addresses and keys: [`apps/backend/docs/urls.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md).
