# Upgrades, backups and logs

All commands run in `apps/backend/deploy`.

## Upgrading

```bash
docker compose pull
docker compose run --rm migrate && docker compose up -d
```

With `PLETYVO_VERSION=latest` in `.env`, `pull` fetches the newest release. With a release's tag, change it to the new one first.

The reverse proxy's configuration isn't in the images: `caddy/Caddyfile` is your own copy. When a release changes it (its notes say so), take the new `caddy/Caddyfile` from the release, keeping what you changed in yours, and restart Caddy so it reads it: `docker compose restart caddy`. The release that brings group profiles adds `/personas/*` to the paths sent to the backend; without it, other servers can't reach them. The release that opens profiles to people of other servers adds `/people-api/*`; without it, people elsewhere can't open the profiles of people here. The release that brings encrypted group chats adds `/group-chats-api/*`; without it, people on other servers can't take part in the group chats of people here.

People who have Pletyvo open don't need to reload it themselves. An open tab or installed app looks for a new web app every hour and whenever it comes back to the front. Once it has one, it shows "A new version of Pletyvo is ready" with a Reload button, and loads the new version by itself on the next move to another page, or once it's in the background with nothing unsent in it (typed text or pictures picked for a post). The upgrade to the release that brings this is the exception: a tab or installed app opened before it keeps the old web app, which can't move by itself. It needs reloading or reopening by hand, sometimes twice (the first time can still bring up the old version), and moves by itself on every later upgrade.

`migrate` applies the new version's migrations while the old backend keeps serving. They run in a single transaction: if one fails, nothing changes, the command stops before `up`, and the old backend (and [worker](./docker.md#a-worker-beside-the-backend), if you run one) keeps running on the old schema. Its output says why. Fix the cause (or go back to the previous version: set `PLETYVO_VERSION` to its tag and `pull` again), then run the last line again.

Don't upgrade with a plain `docker compose pull && docker compose up -d`: Compose stops the old backend before `migrate` runs, so a failed migration would leave the instance down until the next successful run. `up -d` replaces the workers along with the backend, on the same release.

A migration that succeeded is in the database for good. Going back to an older version needs the migrations it doesn't have reverted first, or a restore from the backup taken before the upgrade (see [Backups](#backups)).

To revert, first see which migrations to undo. The older release's own image lists the migrations it has, and `migration:show` with the current one marks the applied ones with `[X]`:

```bash
docker run --rm ghcr.io/pletyvo-social/pletyvo-backend:OLDER_TAG ls dist/database/migrations
docker compose run --rm migrate node node_modules/typeorm/cli.js -d dist/database/data-source.js migration:show
```

The two lists name each migration differently (`1796910000000-actor-verified.js`, `ActorVerified1796910000000`); match them by the number. Undo only the applied migrations that the first list doesn't have. Reverting one the older release has too loses what it holds: reverting `ActorVerified1796910000000`, for example, drops every check mark, and running it again doesn't bring them back. Some of the ones to undo lose data as well: reverting `FriendRequestMessage1797068000000` drops the notes sent with friend requests still waiting for an answer (the requests themselves stay), and upgrading again doesn't bring them back. Reverting `Moderation1798300000000` drops who is an administrator, the blocks in force with their reasons, and the whole moderation log (`moderation_actions`); bans stay (they are `disabled_at`), but the older release has no way to lift them. Upgrading again doesn't bring the rest back either: keep the backup taken before the upgrade, or dump that table and the `users` columns `role`, `blocked_until` and `block_reason` before you revert it. Reverting `BlockedDomains1799300000000` drops every blocked domain, and the older release blocks no server at all; upgrading again brings back `ru` alone. Answers cached before the rollback can outlive it by up to 15 minutes; to drop them at once after upgrading again, run `docker compose exec redis redis-cli INCR pletyvo:domain-rules:version` (with your `REDIS_PREFIX` in place of `pletyvo:`). Stop the backend and the workers, so that nothing writes in the newer version's way while the older one isn't running yet, then revert:

```bash
docker compose stop backend worker
docker compose run --rm migrate node node_modules/typeorm/cli.js -d dist/database/data-source.js migration:revert
```

Each run of the second line, with the newer image, undoes the newest applied migration; run it once for each migration to undo. Then set `PLETYVO_VERSION` to the older tag, `pull` and `up -d`. A revert can set data aside that the older version can't read (comments, for one), and upgrading again brings it back. So when you upgrade again after going back, stop the backend and the workers before `migrate` too, as the older backend would read that data as its own.

## Backups

Back up three things:

- **The database** holds everything people wrote, their accounts, and each actor's private signing keys.
- **The `media` volume** holds the uploaded pictures and videos (with S3 storage, the bucket holds them instead).
- **`.env`** holds the secrets.

The `caddy-data` volume holds the TLS certificate; without it Caddy simply asks Let's Encrypt for a new one. CrowdSec's volumes hold its bans and settings, which it rebuilds too.

Redis holds a cache, the queue of activities waiting to be delivered to other servers, the Web Push notifications waiting to be sent, the pictures of people on other servers waiting to be copied, and the queue of posts whose photos and videos are to be processed (the posts are in the database, and queued again if Redis lost them). Nothing people wrote lives only there, but the queue matters: while a server is down, its deliveries wait in Redis, deletions and edits included. Lose Redis and those are never sent, so that server keeps showing a post that was deleted here, or its older text. The `redis-data` volume keeps the queue across restarts; to keep it across a move or a restore onto a new machine too, back up that volume with the others.

```bash
# Database
docker compose exec -T postgres pg_dump -U pletyvo -Fc pletyvo > pletyvo.dump

# Pictures
docker run --rm -v pletyvo_media:/media:ro -v "$PWD":/backup alpine \
  tar czf /backup/media.tar.gz -C /media .

# The delivery queue (optional)
docker run --rm -v pletyvo_redis-data:/data:ro -v "$PWD":/backup alpine \
  tar czf /backup/redis.tar.gz -C /data .
```

::: warning Keep backups private
A database dump contains password hashes and every actor's private key. Anyone holding it can sign activities as your users. Encrypt backups that leave the server.
:::

To restore the database into a fresh instance, start only Postgres and wait until it accepts connections, restore the dump, and start everything only if the restore succeeded:

```bash
docker compose up -d --wait postgres
docker compose exec -T postgres pg_restore -U pletyvo -d pletyvo --clean --if-exists < pletyvo.dump \
  && docker compose up -d
```

`up -d` runs `migrate` first, so the backend runs the version that `PLETYVO_VERSION` names, with that version's migrations applied to the restored database. To go back to the version the backup was taken on, set `PLETYVO_VERSION` to its tag and `docker compose pull` before these commands, and on an instance that is running, `docker compose stop backend worker` first. A restore brings back the database as it was when the dump was made: whatever people wrote after that is gone.

To bring the delivery queue along, unpack `redis.tar.gz` into the `pletyvo_redis-data` volume before the last command (`docker run --rm -v pletyvo_redis-data:/data -v "$PWD":/backup alpine tar xzf /backup/redis.tar.gz -C /data`).

## Administrators and moderation

Administrators of your server have a Moderation page in the app (under a line in the side menu; on a phone, in the account menu). There they find people of your server and:

- **block** someone for a while (1, 3, 7 or 30 days, or until a date, at most 365 days), with a reason they read when they try to sign in. They are signed out everywhere at once, and sign in again by themselves when the time is up. An administrator can change the block or lift it early.
- **ban** someone: signed out everywhere and refused at sign-in until an administrator lifts the ban. Others see a notice in place of their profile, and a drawing of a ball of yarn in place of their avatar. What they wrote stays.
- **verify** someone: a check mark after their name. Hovering over it, tapping it or reaching it with the keyboard says that the administrators of your server confirmed them. Only people from your own server can be verified; verification isn't sent to other servers, since ActivityPub carries no verified status that a server could trust.

Administrators can't act on other administrators, or on themselves. Nothing here reaches other servers: a banned person's posts that other servers already have stay there.

### Server rules

On the Moderation page's **Rules** tab, administrators write the server's rules, one per line: at most 30, of up to 500 characters each. Saving publishes them at once. People read them on the sign-up page, where they have to accept them, and at `/rules`, which anyone can open. Once signed up, people find them in the feed's "Your server" card and in Settings. Until there are any, signing up doesn't ask to accept rules.

The rules are shown as written and aren't translated, so write them in the languages your people read. Changing them doesn't notify people who already have an account, or ask them to accept the rules again.

### Blocking servers

On the Moderation page's **Federations** tab, administrators block other servers by domain. A rule covers the domain and every address under it: `ru` blocks every server in `.ru`, `someserver.ru` blocks it and `a.someserver.ru`. A rule may also be an IP address, which blocks that address alone. Unicode domains work as typed (`рф`).

The migration that adds blocking blocks `ru`: a new install starts that way, and an existing one blocks every server in `.ru` from the moment it upgrades, friendships and follows there included. To keep talking to them, unblock `ru` on the Federations tab after the upgrade.

A block works both ways, at once:

- A request signed by a key of a blocked server is refused (403) before anything is fetched to check it: inbox deliveries, signed fetches of profiles and posts, and the requests other Pletyvo servers make. An activity whose author is on a blocked server is ignored, even when an allowed server passes it on, and a group on an allowed server shows nothing new they write there.
- Your server delivers nothing to a blocked server, fetches nothing from it (profiles, keys, posts, redirects to it included), and finds nobody there: looking up `@name@blocked.example` says the server is blocked.

What a block does not do:

- What your server already has from a blocked server stays: its people, their posts and comments, friendships, follows and conversations. Nothing new comes or goes; unblocking lets it through again from then on.
- What wasn't sent during a block isn't sent after it: an edit or deletion of a post, a deleted message, an unfriending. The blocked server keeps what it had, and may still show an old post, or a message deleted here, after unblocking.
- Requests that are not signed (WebFinger, NodeInfo, public profiles and posts) don't say which server sent them, so they are answered as before.
- The check covers every outgoing request of the backend, not only federation. A rule that covers your S3 endpoint stops uploads and pictures: with AWS that is `s3.<region>.amazonaws.com`, so `com` or `amazonaws.com` would; with Cloudflare R2, `r2.cloudflarestorage.com`. A rule as wide as `com` would also stop hCaptcha and Web Push, and one that covers `push.pletyvo.social` the notifications on iPhones.
- Your server's own domain is never blocked. A rule that would cover it can't be added, and one that does all the same (the migration's `ru`, for a server at `example.ru`) applies to every other host but yours.

Answers are cached in Redis for 15 minutes, per host, and a change applies at once: every answer cached before it stops counting. If Redis doesn't take the change (it is down or slow at that moment), the backend logs a warning, and the change applies to each host as its answer runs out, at most 15 minutes later. Adding or removing the same rule again applies it at once.

### Making the first administrator

The app has no screen for this: you set it in the database, by username.

```bash
# Make @olena an administrator
docker compose exec -T postgres psql -U pletyvo -d pletyvo -c \
  "UPDATE users SET role = 'admin' WHERE actor_id = (SELECT id FROM actors WHERE domain IS NULL AND type = 'person' AND username = 'olena');"

# Take it back
docker compose exec -T postgres psql -U pletyvo -d pletyvo -c \
  "UPDATE users SET role = 'user' WHERE actor_id = (SELECT id FROM actors WHERE domain IS NULL AND type = 'person' AND username = 'olena');"

# Every administrator
docker compose exec -T postgres psql -U pletyvo -d pletyvo -c \
  "SELECT a.username FROM users u JOIN actors a ON a.id = u.actor_id WHERE u.role = 'admin' ORDER BY a.username;"
```

With Podman Quadlets, run the same statements with `podman exec -i pletyvo-postgres psql -U pletyvo -d pletyvo -c "..."`.

`UPDATE 1` means it worked; `UPDATE 0` means no local person has that username (usernames are stored in lower case). The role counts from the person's next request: the Moderation item shows the next time the app loads.

### What administrators did

Every block, ban, verification and their removal is kept in `moderation_actions`, with the administrator, the reason and the end of a block. The app writes it and doesn't show it; read it with:

```bash
docker compose exec -T postgres psql -U pletyvo -d pletyvo -c \
  "SELECT a.created_at, a.action, t.username AS person, m.username AS administrator, a.reason, a.ends_at
   FROM moderation_actions a
   JOIN actors t ON t.id = a.target_actor_id
   LEFT JOIN actors m ON m.id = a.moderator_actor_id
   ORDER BY a.created_at DESC LIMIT 50;"
```

## Logs

```bash
docker compose logs -f backend
docker compose logs -f worker
docker compose logs -f caddy crowdsec
```

The backend logs one JSON object per line. Activity records (`"context":"Activity"`) carry ids only, never emails, names, addresses or post text.

Whatever does the background work (the backend, or the worker beside it) logs a line for each piece of it done, by id:

| Context               | Lines                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `SignupCodeProcessor` | `Sent signup-code_<sign-up id>_<send>`, or `Dropped ...` for a code replaced or expired before it went out |
| `PushProcessor`       | `Sent <notification or message id>_<subscription id>`, or `Dropped ...` with the reason                    |
| `OutboxRelay`         | `Handled <topic> <id> in <n> ms`: a change handed to federation                                            |
| `Fedify`              | `Delivered Create to another server`, `Processed Follow from another server`                               |

To check that a sign-up code went out (in the `worker`'s log instead, if you run one):

```bash
docker compose logs backend | grep SignupCodeProcessor
```

`LOG_LEVEL=warn` in `.env` keeps only warnings and errors; the default, `log`, keeps these lines too.

## Health

`GET /api/v1/health` answers `200` while the backend can reach its database, and `503` when it can't or while it shuts down. The image's own health check uses it, so `docker compose ps` shows `healthy`.

## Postgres and the server's memory

Postgres starts with settings for a small server with an SSD. Two of them go with the server's memory; set them in `.env`, then run `docker compose up -d`, which restarts Postgres:

| Variable | What it is | 2 GB (default) | 4 GB | 8 GB |
| --- | --- | --- | --- | --- |
| `POSTGRES_SHARED_BUFFERS` | Postgres' own cache, about a quarter of the memory | `512MB` | `1GB` | `2GB` |
| `POSTGRES_EFFECTIVE_CACHE_SIZE` | How much Postgres may expect to be cached in all, its own cache and the system's, about a half. It reserves nothing | `1GB` | `2GB` | `4GB` |

With Podman Quadlets, change them on the `Exec=` line of `pletyvo-postgres.container`, then run `systemctl --user daemon-reload` and `systemctl --user restart pletyvo-postgres`.

## Stopping and restarting

`docker compose stop` sends the backend `SIGTERM`. It stops accepting requests, finishes what is in progress (deliveries included), closes its connections and exits. It has 30 seconds to do so before Docker kills it. A worker does the same with its deliveries; what it hadn't started waits for the next one.
