# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Pletyvo: federated (ActivityPub) social network. pnpm monorepo, ESM everywhere, Node version in `.nvmrc`.

## Layout

- `apps/backend`: NestJS + TypeORM (PostgreSQL) + Redis/BullMQ. Its rules and commands are in `apps/backend/AGENTS.md`, which you must read and follow for backend work.
- `apps/frontend`: React + Vite PWA (`src/sw.ts`), i18next. Conventions (themes as CSS variables, i18n, PWA) are in `apps/frontend/README.md`.
- `apps/mobile`: the iPhone and Android app: React Native + Expo, TypeScript. Its screens and the phone's own code; the logic is in `packages`. Its rules are in `apps/mobile/README.md`.
- `apps/push-relay`: a small Node service (no framework, no database, no build) that passes servers' encrypted pushes on to Apple for the iPhone app. Only the app's publisher runs it; `apps/push-relay/README.md` describes it.
- `packages/core`: `@pletyvo/core`, the apps' logic without their screens: the server's data as hooks (TanStack Query), the app's own state (Zustand), encrypted messages, limits and wording.
- `packages/api-client`: `@pletyvo/api-client`, the API's client: requests, session, uploads, live stream, and the `platform` object an app hands in.
- `packages/types`, `packages/i18n`: what the client API sends and takes (types only); the interface's words in `src/locales/{uk,en}.json`.
- `packages/e2ee`: `@pletyvo/e2ee`, the encryption of private messages as plain functions over bytes (post-quantum hybrids on noble). For devices: the backend uses it in tests only and never runs it. Its byte formats are pinned by `src/vectors.json`.
- `docs`: VitePress site. `docs/guide/architecture.md` maps the backend modules; `docs/self-hosting/` is the operator guide. `docs/adr/` holds the decision records: in English only, and not part of the site.

## Architecture

- One backend process serves two faces: the client API under `/api/v1/*` (Nest controllers, bearer token + HttpOnly refresh cookie, contract in `apps/backend/docs/openapi.yaml`), and federation at root paths (`/users/:name`, `/inbox`, `/.well-known/*`, ...) answered by Fedify middleware mounted before Nest's body parsers.
- Outgoing federation goes through a transactional outbox (`@nestjs/outbox`) in the same database.
- Backend domain modules follow the pattern `*.entity.ts` / `*.schemas.ts` (Zod input) / `*.views.ts` (Zod output) / `*.controller.ts` / `*.service.ts`.
- The frontend calls the API through `@pletyvo/api-client/api` (`ApiError` carries the backend `errorCode`). Vite proxies `/api` to `localhost:3000` in dev, so app and API share one origin. Private messages are encrypted and decrypted on the device (`@pletyvo/core/e2ee/*` and `@pletyvo/core/messages/*`, over `@pletyvo/e2ee`); the server is not trusted with keys or text.
- The packages hold no browser code (the linter refuses `window`, `document`, `localStorage`, ...): what they need of the device, the app hands in as it starts (`apps/frontend/src/platform.ts`). Code that needs a page stays in `apps/frontend/src/lib`.
- The server's data is read with `useResource`, `usePaged` and `usePosts` of `@pletyvo/core`, under the rules in `docs/guide/architecture.md` ("What the apps share"): nothing is read again by itself, no `useInfiniteQuery`, decrypted text is never in a query.

## Commands

```sh
pnpm install
pnpm build | pnpm test | pnpm lint            # all workspaces

pnpm --filter frontend dev                    # http://localhost:5173
pnpm --filter frontend test                   # Vitest, jsdom, *.test.ts beside code

pnpm --filter backend db:up                   # Postgres + Redis (compose-dev.yaml)
pnpm --filter backend start:dev               # needs apps/backend/.env (copy .env.example)
pnpm --filter backend test                    # unit, *.spec.ts, no DB
pnpm --filter backend test:e2e                # test/*.e2e-spec.ts + *.db-spec.ts, needs db:up
pnpm --filter backend typecheck               # also checks spec files
pnpm --filter backend openapi                 # regenerate openapi.yaml after route changes

pnpm --filter @pletyvo/core test              # also typecheck, lint; the same in the other packages
pnpm --filter push-relay test                 # also typecheck, lint; an Apple of its own on localhost
pnpm --filter mobile test                     # Jest; also typecheck, lint
pnpm --filter mobile ios                      # or android: builds the app, opens the simulator
pnpm --filter mobile test:device ios          # or android: the encryption's tests inside the app

# single test file
pnpm --filter backend exec vitest run src/common/activity-log.spec.ts
pnpm --filter backend exec vitest run --config vitest.config.e2e.ts test/posts.e2e-spec.ts
```

## Rules

- Every UI string, error and email text exists in both English and Ukrainian.
- No trackers, telemetry, analytics, CDNs or Google Fonts.
- Repo is public and AGPL-3.0: no secrets.

## Developing

Delegate to a subagent only for large tasks that are genuinely independent and parallelizable, such as
a wide multi-file investigation or else. Do not delegate work you can finish yourself in a handful of tool
calls. If one subagent can complete the task, use one rather than several, and keep spawn counts low.

When a subagent has reported on something or fixed something, do not start another subagent to re-check
its work: that leads to a loop of rechecking.
