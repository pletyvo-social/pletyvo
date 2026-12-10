# Database schema

Pletyvo stores everything in PostgreSQL 18. Redis holds only Fedify's cache and its delivery queue, which can be lost without losing data.

The schema is defined by the hand-written migrations in [`apps/backend/src/database/migrations`](https://github.com/pletyvo-social/pletyvo/tree/main/apps/backend/src/database/migrations), and the TypeORM entities must match them. This page explains the design; when it and a migration disagree, the migration wins.

## Rules for every table

- **Ids are UUIDv7**, generated in the app by `newId()` (`src/common/ids.ts`). They are ordered by time, so `ORDER BY id DESC` is newest first and an id works as a page cursor.
- **Times are `timestamptz`.**
- **Enumerations are `text` with a `CHECK`**, not Postgres enums, so adding a value is one migration that swaps the constraint.
- **Constraints have explicit names** (`posts_wall_actor_id_fkey`, `users_email_check`), which makes errors and migrations readable.
- **Schema changes only through migrations.** `synchronize` is off. Every migration must also revert cleanly: the test setup runs them all, reverts them all and runs them again, and `migration:generate --dr` must report no drift.

## The actor model

The central table is `actors`. Every person and every group, **on this server or on another one**, is a row in it:

- a local actor has `domain = NULL` and a `username` that follows the local name rules (`^[a-z0-9_]{3,30}$`);
- a remote actor has its server's `domain`, as federation learned it;
- `uri` is the actor's permanent ActivityPub id, unique across the fediverse.

Posts, follows, memberships and media point at actors, not at users. So a wall post by someone from another server, or a group whose member lives elsewhere, needs no special case. A `users` row exists only for people who sign in here: it holds the email and password, and points at its person actor.

People and groups share one namespace on a server (`actors_username_domain_key`, case ignored), so `/walls/:name` and `@name@domain` find either.

## Diagram

**Accounts and profiles**

```mermaid
erDiagram
  actors ||--o{ actor_keys : "signs with"
  actors ||--o| users : "local account"
  users ||--o{ refresh_tokens : "sign-ins"
  actors ||--o| profiles : ""
  actors ||--o| profile_appearance : ""
  actors ||--o| profile_settings : ""
```

**Content**

```mermaid
erDiagram
  actors ||--o{ posts : "author, wall"
  posts ||--o{ post_media : ""
  media ||--o{ post_media : ""
  actors ||--o{ media : "owner"
  media |o--o{ profile_appearance : "avatar, cover"
```

**Groups and follows**

```mermaid
erDiagram
  actors ||--o| groups : "if type = group"
  groups ||--o{ group_members : ""
  actors ||--o{ group_members : "member"
  actors ||--o{ follows : "follower, followed"
```

## Tables

### `actors` and `actor_keys`

| Column | Notes |
| --- | --- |
| `type` | `person` or `group` |
| `username`, `domain` | Local: `domain` is `NULL`. Unique per server, case ignored |
| `uri`, `inbox_url`, `shared_inbox_url` | ActivityPub id and inboxes; for local actors they are built by `InstanceUrls` and never change |
| `display_name`, `summary` | Shown name and bio (a group's name and description) |
| `public_key_pem` | A remote actor's key, as last fetched |

`actor_keys` holds a local actor's two key pairs, `rsa` (HTTP Signatures) and `ed25519` (Object Integrity Proofs), keyed by `(actor_id, algorithm)`. Fedify numbers keys by position, so the RSA pair stays first. Their public ids are listed in [`docs/urls.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md#keys).

### `users` and `refresh_tokens`

`users` is a local account: `email` (stored lower-case, unique), `password_hash`, `locale` (`en` or `uk`), `email_verified_at` and `disabled_at`. `actor_id` is unique, one account per person actor, and can't be deleted while the account exists (`ON DELETE RESTRICT`).

`refresh_tokens` stores only a hash of each refresh token. Tokens of one sign-in share a `family_id`; each refresh marks the old token `used_at` and issues a new one. A token used twice means it leaked, so the whole family is revoked (`refresh_token_family_revocations`). `expires_at` limits one token (7 days by default), `family_expires_at` the whole sign-in (30 days). A scheduled job deletes expired rows.

### `profiles`, `profile_appearance`, `profile_settings`

Three one-to-one tables keyed by `actor_id`, split by who reads them and how often they change:

| Table | Holds |
| --- | --- |
| `profiles` | `links` (up to 4, JSON array), `location`, `birth_date` and its own `birth_date_visibility` (`only_me`, `signed_in`, `everyone`) |
| `profile_appearance` | `accent` (`sand`, `oak`, `grey_wood`, `beige`), `cover_pattern` (`weave`, `stripes`, `none`), `avatar_media_id`, `cover_media_id`, `layout` (section order). Groups have a row too |
| `profile_settings` | `profile_visibility` (`everyone`, `signed_in`) and `wall_policy`: who may post on the wall (`owner_only`, `signed_in`, `nobody_else`) |

### `posts` and `post_media`

| Column | Notes |
| --- | --- |
| `id`, `uri` | UUIDv7, and the permanent federated address `{INSTANCE_URL}/posts/{id}` |
| `author_actor_id` | Who wrote it |
| `wall_actor_id` | Whose wall it is on: the author's own, another person's, or a group's |
| `content_source`, `content_html` | The text as written, and safe HTML made from it (everything escaped, only http(s) links) |
| `visibility` | `public`, `followers` or `wall_only` |
| `reply_to_post_id` | For comments, later |
| `edited_at`, `deleted_at` | Deleting erases the text and media but keeps the row, so the federated id can answer that the post is gone |

The wall index is `(wall_actor_id, id DESC) WHERE deleted_at IS NULL`: a page of a wall is `WHERE wall_actor_id = ? AND id < :cursor ORDER BY id DESC`, and stays stable while new posts arrive.

Who may read a post is decided in one place for queries, `whereVisible()` in `src/posts/post-visibility.ts`, and in `PostPolicy` for a single post.

`post_media` attaches up to 10 pictures to a post, in order (`position` 0 to 9).

### `groups` and `group_members`

A group is an actor of type `group`: its slug, name and description stay in `actors`, its look in `profile_appearance`. The `groups` row adds `topics` (up to 5, with a GIN index for search), `join_policy` (`open`, `request`, `invite`), `post_policy` (`members`, `admins`) and `created_by_actor_id`.

`group_members` has one row per actor and group, with a `role` (`member`, `moderator`, `admin`, `owner`) and a `status` (`active`, `pending`, `invited`, `banned`). Only active members carry a role above `member`, and every active member has `joined_at`.

### `media`

One row per uploaded or remote picture: `owner_actor_id`, `kind` (`avatar`, `cover`, `post_image`), `mime`, `width`, `height`, `size`, `blurhash` and `alt_text`. Exactly one of `storage_key` (a file we store) or `remote_url` (a picture on another server) is set. Uploads nobody uses are deleted by a scheduled job.

### `follows`

Who follows whom, between any two actors, local or remote: `status` is `pending` or `accepted`, and `uri` is the id of the `Follow` activity, so an `Undo` can find it. An actor can't follow itself.

## Migrations

| Migration | Adds |
| --- | --- |
| `Init` | `actors`, `actor_keys` |
| `Users` | `users` |
| `RefreshTokens` | `refresh_tokens`, `refresh_token_family_revocations` |
| `Profiles` | `profiles`, `profile_appearance`, `profile_settings` |
| `Posts` | `posts`, `post_media`; the `nobody_else` wall policy |
| `Groups` | `groups`, `group_members` |
| `Media` | `media`, and the foreign keys to it from `post_media` and `profile_appearance` |
| `Follows` | `follows` |

To change the schema, write a new migration by hand in `src/database/migrations/` (SQL with explicit constraint names), update the entities, then check:

```sh
pnpm migration:run
pnpm migration:revert
pnpm migration:run
pnpm build && pnpm typeorm migration:generate src/database/migrations/x --dr   # must report no changes
```

In development the app applies pending migrations at startup. In production they run as a release step (`DB_RUN_MIGRATIONS=false` and the `migrate` service in `deploy/compose.yaml`).
