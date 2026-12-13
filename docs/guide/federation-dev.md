# Two servers for development

To try federation by hand you need two Pletyvo servers that can reach each other. One command starts both, each with its own database, Redis keys and web app, on your machine.

## Why it works this way

- Browsers treat every `*.localhost` name as loopback, so `a.localhost` and `b.localhost` need no `/etc/hosts` entry, and each has its own cookies. (Two servers on `localhost:3101` and `localhost:3102` would share cookies.)
- The servers speak plain http. Fedify, the federation library, refuses private addresses and looks people up over https only. The development switch `FEDERATION_ALLOW_INSECURE=true` lifts both: federation may fetch from and deliver to localhost, a lookup that finds nothing over https is tried over http, and plain-http actors and inboxes are accepted (without it they are refused, and nothing is sent to them).
- The script sets that switch in the two env files it writes.

::: danger Never in production
`FEDERATION_ALLOW_INSECURE` is for development only. It would let other servers make yours reach into its own network. The server refuses to start with it on when `NODE_ENV=production`.
:::

## The two servers

| | A | B |
| --- | --- | --- |
| Web app | `http://a.localhost:5101` | `http://b.localhost:5102` |
| Backend | `http://a.localhost:3101` | `http://b.localhost:3102` |
| Handle | `@alice@a.localhost:3101` | `@bob@b.localhost:3102` |
| Database | `pletyvo_a` | `pletyvo_b` |
| Redis prefix | `pletyvo-a:` | `pletyvo-b:` |

Postgres and Redis are the containers of `compose-dev.yaml` (`pnpm db:up`). Other container names: set `PG_CONTAINER` and `REDIS_CONTAINER`.

## Commands

Run them in `apps/backend`; everything generated goes to `apps/backend/var/federation-dev/` (git ignores it).

```sh
scripts/federation-dev.sh up       # databases, env files, build, four processes
scripts/federation-dev.sh seed     # alice on A, bob on B
scripts/federation-dev.sh status   # what runs, and each server's name
scripts/federation-dev.sh restart  # rebuild and restart both backends
scripts/federation-dev.sh logs a   # follow a backend's log (a or b)
scripts/federation-dev.sh down     # stop everything
scripts/federation-dev.sh reset    # down, then drop databases, Redis keys and generated files
```

`pnpm federation:dev <command>` does the same.

## Accounts

`seed` signs up `alice@a.test` on A and `bob@b.test` on B, both with the password `pletyvo-dev-password`. Open the two web apps in two browser windows, sign in as each, and search for `@bob@b.localhost:3102` as alice (and `@alice@a.localhost:3101` as bob).

## Logs and a clean start

Each process logs to `var/federation-dev/{a,b}-api.log` and `{a,b}-web.log`. `reset` removes both databases, both Redis prefixes and every generated file, so the next `up` starts from nothing.
