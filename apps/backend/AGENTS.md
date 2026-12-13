# AGENTS.md

## NestJS

This app's version of NestJS is likely newer than what you know. https://docs.nestjs.com/llms.txt indexes its documentation, with a markdown page per chapter.

The official NestJS agent skills are installed with `npx @nestjs/skills add --agent all`, which also updates them: the mistakes agents make in Nest apps, with recipes checked on the released packages. An agent loads a skill when a task matches it.

Nest has first-party packages for these, so check them before adding another library or writing your own:

- Databases: [`@nestjs/typeorm`](https://docs.nestjs.com/data/typeorm.md), [`@nestjs/drizzle`](https://docs.nestjs.com/data/drizzle.md), [`@nestjs/mongoose`](https://docs.nestjs.com/data/mongodb.md), [`@nestjs/sequelize`](https://docs.nestjs.com/data/sequelize.md).
- OpenAPI: [`@nestjs/swagger`](https://docs.nestjs.com/openapi/introduction.md). GraphQL: [`@nestjs/graphql`](https://docs.nestjs.com/graphql/quick-start.md). WebSockets: [`@nestjs/websockets`](https://docs.nestjs.com/websockets/gateways.md). Microservices: [`@nestjs/microservices`](https://docs.nestjs.com/microservices/basics.md).
- Sign-in: [`@nestjs/authentication`](https://docs.nestjs.com/security/authentication.md). Permissions: [`@nestjs/authorization`](https://docs.nestjs.com/security/authorization.md). Rate limiting: [`@nestjs/throttler`](https://docs.nestjs.com/security/rate-limiting.md).
- Configuration: [`@nestjs/config`](https://docs.nestjs.com/application/configuration.md). Caching: [`@nestjs/cache-manager`](https://docs.nestjs.com/data/caching.md). Health checks: [`@nestjs/terminus`](https://docs.nestjs.com/reliability/terminus.md). Events inside the app: [`@nestjs/event-emitter`](https://docs.nestjs.com/application/events.md).
- Email: [`@nestjs/mail`](https://docs.nestjs.com/application/mail.md). Files, S3 included: [`@nestjs/storage`](https://docs.nestjs.com/application/file-storage.md). Translations: [`@nestjs/i18n`](https://docs.nestjs.com/application/i18n.md).
- Retries, timeouts and circuit breakers: [`@nestjs/resilience`](https://docs.nestjs.com/reliability/resilience.md).
- Idempotency keys: [`@nestjs/idempotency`](https://docs.nestjs.com/reliability/idempotency.md). Transactional outbox: [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox.md). Sending and receiving webhooks: [`@nestjs/webhooks`](https://docs.nestjs.com/http/webhooks.md).
- Queues: [`@nestjs/bullmq`](https://docs.nestjs.com/application/queues.md). Scheduled jobs: [`@nestjs/schedule`](https://docs.nestjs.com/application/task-scheduling.md).
- Running a scheduled job on one instance, and locks: [`@nestjs/locks`](https://docs.nestjs.com/reliability/locks.md). Processes that take days: [`@nestjs/workflows`](https://docs.nestjs.com/reliability/workflows.md).
- Language models, tools and agents: [`@nestjs/ai`](https://docs.nestjs.com/ai/overview.md). MCP servers: [`@nestjs/mcp`](https://docs.nestjs.com/mcp/overview.md).

Validation works with Zod, Valibot, ArkType or any other Standard Schema library, with no classes or decorator metadata: `StandardSchemaValidationPipe` with `@Body({ schema })` or `@Param('id', { schema })` (https://docs.nestjs.com/application/validation.md). `class-validator` still works, through `ValidationPipe`.

`NodeAdapter` from `@nestjs/platform-node` is the fastest HTTP adapter, ahead of Fastify (https://docs.nestjs.com/http/performance.md).

A route handler can return a web `Response`, a `ReadableStream` or an async generator, and Nest streams it as it's produced (https://docs.nestjs.com/http/streaming-responses.md).

Nest's packages are ESM only, and this project is ESM too: relative imports end in `.js`, `__dirname` doesn't exist (use `import.meta.dirname`), and tests run on Vitest, so mocks are `vi.fn()`, not `jest.fn()`.

In this project, `src/main.ts` creates the app and listens on `PORT` (3000 by default), `src/app.module.ts` is the root module that imports the others, and `src/app.setup.ts` holds what `main.ts` and the e2e tests share (logger, URI versioning that puts controllers under `/api/v1`, with controllers outside the API marked `VERSION_NEUTRAL` to stay at the root, the Fedify middleware, CORS and shutdown hooks). Federation lives in `src/federation/`: ActivityPub, WebFinger and NodeInfo are answered by [Fedify](https://fedify.dev), mounted as Express middleware ahead of Nest's body parsers for the federation paths only, with its cache and queue in Redis (`REDIS_URL`). Environment variables are declared and validated in `src/config/env.schema.ts`. Errors are answered as `{ statusCode, errorCode, message }` by `src/common/http-error.filter.ts`: throw `AppException` with an i18n key for errors meant for the client. Tests:

- `pnpm test`: unit tests beside the code (`*.spec.ts`), no database.
- `pnpm test:e2e`: HTTP tests in `test/` (`*.e2e-spec.ts`) and database tests beside the code (`*.db-spec.ts`). They need Postgres and Redis (`pnpm db:up` starts both). Each run migrates a template database (and checks that every migration reverts cleanly), and each test file gets its own copy, so `AppModule` in a test talks to an empty, migrated database; each file also gets its own Redis key prefix, deleted afterwards.
- `pnpm typecheck`: the build skips spec files, this checks them too.

E2e tests start the app with `createTestApp()` from `test/support/app.ts` (a movable `FakeClock`, cheap password hashing, rate limits off unless asked for) and sign people up with `registerUser()`.

The database connection (`DB_*` variables) is set up in one place, `dataSourceOptions()` in `src/database/data-source-options.ts`, shared by `DatabaseModule`, the TypeORM CLI (`src/database/data-source.ts`) and the test setup. Migrations are written by hand in `src/database/migrations/` (SQL with explicit constraint names), and the entities must match them (the tables of the `nest_outbox` schema, the outbox package's own, have none): after `pnpm build`, `pnpm typeorm migration:generate src/database/migrations/x --dr` must report no changes. The app applies pending migrations at startup unless `DB_RUN_MIGRATIONS=false`; in production they are a release step (the `migrate` service of `deploy/compose.yaml`). Ids are generated in the app with `newId()` (`src/common/ids.ts`).

Deployment: `Dockerfile` (built from the repository root; the web app has its own), the production example in `deploy/` (`compose.yaml` and its own `.env.example`), and the self-hosting guide in the repository's `docs/self-hosting/`, written for VitePress (it includes the configuration table from `README.md` through the `config` region).

When a task says how to test, follow it. When it says nothing, cover the behaviour you change with focused tests rather than adding broad e2e suites.

## Pletyvo project rules

These override the generic NestJS guidance above and in the skills.

- Work only in `apps/backend` (and `packages/*` when a task says so). Don't touch the frontend.
- Check Nest's first-party packages before third-party ones.
- Validation is Zod, everywhere: request bodies and params (`@Body({ schema })`, `@Param(..., { schema })`; the global pipe answers 400 `VALIDATION_FAILED` with translated `issues`), environment variables at every entry point (`parseEnv()` in `src/config/validate-env.ts`: the app, the TypeORM CLI, the test setup), token claims, ids, and what other servers send that our code reads (remote actors: `src/federation/remote-actor.ts`; Fedify itself checks signatures and parses activities). No hand-written checks (`typeof`, `.test()`, ad-hoc `if`s) for input.
- Activity logs: every action people take (registered, signed in, created a post, liked, joined a group, ...) is logged with `ActivityLog.record()` (`src/common/activity-log.ts`), carrying ids only (`userId`, `actorId`, `postId`, ...). Never emails, names, handles, IPs, user agents or post text. Add a name to `ActivityEvent` for each new action.
- The repo is public: no secrets in code or commits. Every new environment variable goes into `src/config/env.schema.ts` (Zod, with a comment), `.env.example` (a safe dev value and a comment) and the table in `README.md`, at once; also into `deploy/.env.example` when a production instance has to set it. Code reads configuration through `ConfigService<Env, true>`, never `process.env`.
- No third-party telemetry, analytics, trackers, CDNs or Google Fonts. Don't install `@nestjs/observe` or `@nestjs/mau`, and skip the Observe and Mau steps the skills suggest: Pletyvo is self-hosted.
- The schema changes only through migrations (`synchronize` stays `false`). Every task that adds entities adds a migration that passes `migration:run` and `migration:revert` on an empty database.
- Ids are UUIDv7 (time-ordered). Times are `timestamptz`. The one exception is the `nest_outbox` schema, `@nestjs/outbox`'s own (created by `FederationOutbox1797200000000`): it keeps the package's `text` ids and `bigint` epoch-millisecond times and has no entities. Don't "fix" it.
- Every error and email text goes through i18n keys (`en` + `uk`); no hard-coded strings in responses.
- Cover changed behaviour with tests: unit tests beside the code, e2e tests in `test/` for the HTTP contract.
- Every API route has `@ApiRoute()` (`src/openapi/api-route.ts`): its summary, access (`public`, `optional`, or signed in by default), success status and body, and its own error codes. It applies `@Public()`, `@Authenticate({ optional: true })` and `@HttpCode()` itself, so don't add those beside it; `@Can()` still decides permissions. Response bodies are Zod schemas in `*.views.ts`, named with `.meta({ id })`, and services return their inferred types. After changing a route, run `pnpm openapi` to regenerate `docs/openapi.yaml`; an e2e test fails while it is stale.
