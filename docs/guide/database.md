# Database schema

Pletyvo stores everything people write in PostgreSQL 18. Redis holds only Fedify's cache and its queue of activities waiting to be delivered to other servers. Losing Redis loses no rows, but it does lose the deliveries still waiting: those servers then miss the edits and deletions they would have received.

The schema is defined by the hand-written migrations in [`apps/backend/src/database/migrations`](https://github.com/pletyvo-social/pletyvo/tree/main/apps/backend/src/database/migrations), and the TypeORM entities must match them. This page explains the design; when it and a migration disagree, the migration wins.

## Rules for every table

- **Ids are UUIDv7**, made by the database (`DEFAULT uuidv7()`), or by the app with `newId()` (`src/common/ids.ts`) when it needs the id before the INSERT. They are ordered by time, so `ORDER BY id DESC` is newest first and an id works as a page cursor.
- **Times are `timestamptz`.**
- **Enumerations are `text` with a `CHECK`**, not Postgres enums, so adding a value is one migration that swaps the constraint.
- **Constraints have explicit names** (`posts_wall_actor_id_fkey`, `users_email_check`), which makes errors and migrations readable.
- **One exception: the `nest_outbox` schema.** It is `@nestjs/outbox`'s own, created by the `FederationOutbox1797200000000` migration from the package's SQL (its constraints named as above). It keeps the package's format: `text` ids and `bigint` epoch-millisecond times. No entity maps its four tables (`messages`, `dead_letters`, `inbox`, `migrations`), and the diagrams below leave it out.
- **Schema changes only through migrations.** `synchronize` is off. Every migration must also revert cleanly: the test setup runs them all, reverts them all and runs them again, and `migration:generate --dr` must report no drift.

## The actor model

The central table is `actors`. Every person and every group, **on this server or on another one**, is a row in it:

- a local actor has `domain = NULL` and a `username` that follows the local name rules (`^[a-z0-9_]{3,30}$`);
- a remote actor has its server's `domain`, as federation learned it;
- `uri` is the actor's permanent ActivityPub id, unique across the fediverse.

Posts, follows, memberships and media point at actors, not at users. So a wall post by someone from another server, or a group whose member lives elsewhere, needs no special case. A `users` row exists only for people who sign in here: it holds the email and password, and points at its person actor.

People and groups share one namespace on a server (`actors_username_domain_key`, case ignored), so `/walls/:name` and `@name@domain` find either.

## Diagrams

Every table with its columns, keys and the foreign keys between them, split into diagrams by area. `PK` is the primary key, `FK` a foreign key, `UK` a unique column; a dashed line is a link by value without a foreign key. In every diagram but the first `actors` shows only its main columns, and `media` in the second only its key.

### Actors and accounts

```mermaid
erDiagram
  actors ||--o{ actor_keys : "actor_id"
  actors ||--o| users : "actor_id"
  users ||--o{ refresh_tokens : "user_id"
  refresh_tokens }o..o| refresh_token_family_revocations : "family_id"
  actors ||--o{ moderation_actions : "target_actor_id, moderator_actor_id"
  actors {
    uuid id PK
    text type "person | group"
    text username
    text domain "NULL = local"
    text uri UK
    text inbox_url
    text shared_inbox_url
    text display_name
    text summary
    boolean verified "local people"
    text public_key_pem "remote actors"
    text icon_url "remote actors"
    text image_url "remote actors"
    timestamptz document_read_at "remote actors"
    timestamptz created_at
    timestamptz updated_at
  }
  actor_keys {
    uuid actor_id PK, FK
    text algorithm PK "rsa | ed25519"
    text public_key_pem
    text private_key_pem
    timestamptz created_at
  }
  users {
    uuid id PK
    uuid actor_id FK, UK
    text email UK
    text password_hash
    timestamptz email_verified_at
    text locale "en | uk"
    timestamptz created_at
    timestamptz disabled_at "banned"
    text role "user | admin"
    timestamptz blocked_until
    text block_reason
    integer session_generation
  }
  refresh_tokens {
    bigint id PK
    text token_hash UK "SHA-256"
    text client "web, app"
    text family_id
    uuid user_id FK
    timestamptz created_at
    timestamptz expires_at
    timestamptz family_expires_at
    timestamptz used_at
    jsonb claims
  }
  refresh_token_family_revocations {
    bigint id PK
    text family_id UK
    timestamptz family_expires_at
  }
  moderation_actions {
    uuid id PK
    text action "block | unblock | ban | unban | verify | unverify"
    uuid target_actor_id FK
    uuid moderator_actor_id FK "NULL once gone"
    text reason "block"
    timestamptz ends_at "block"
    timestamptz created_at
  }
  blocked_domains {
    uuid id PK
    text domain UK "ru, someserver.ru, xn--p1ai, ::1"
    timestamptz created_at
  }
  instance_settings {
    boolean singleton PK "always true: one row"
    text_array rules
  }
```

### Profiles

```mermaid
erDiagram
  actors ||--o| profiles : "actor_id"
  actors ||--o| profile_appearance : "actor_id"
  actors ||--o| profile_settings : "actor_id"
  media |o--o{ profile_appearance : "avatar_media_id, cover_media_id"
  actors {
    uuid id PK
    text type
    text username
    text domain
  }
  profiles {
    uuid actor_id PK, FK
    jsonb links "up to 4"
    text location
    text music "up to 500"
    text quote "up to 300"
    date birth_date
    text birth_date_visibility "only_me | signed_in | everyone"
    timestamptz updated_at
  }
  profile_appearance {
    uuid actor_id PK, FK
    text accent "sand | oak | grey_wood | beige"
    text cover_pattern "weave | stripes | none"
    uuid avatar_media_id FK
    text avatar_source "remote actors"
    uuid cover_media_id FK
    text cover_source "remote actors"
    jsonb layout
    timestamptz updated_at
  }
  profile_settings {
    uuid actor_id PK, FK
    text profile_visibility "everyone | signed_in | friends"
    text wall_policy "owner_only | signed_in | nobody_else"
    timestamptz updated_at
  }
  media {
    uuid id PK
  }
```

### Posts and media

```mermaid
erDiagram
  actors ||--o{ posts : "author_actor_id"
  actors ||--o{ posts : "wall_actor_id"
  posts |o--o{ posts : "reply_to_post_id"
  posts ||--o{ post_media : "post_id"
  media ||--o{ post_media : "media_id"
  actors ||--o{ media : "owner_actor_id"
  users ||--o{ pending_posts : "user_id"
  users ||--o{ published_drafts : "user_id"
  posts ||--o{ post_reactions : "post_id"
  actors ||--o{ post_reactions : "actor_id"
  actors {
    uuid id PK
    text type
    text username
    text domain
  }
  posts {
    uuid id PK "UUIDv7"
    text uri UK
    uuid author_actor_id FK
    uuid wall_actor_id FK
    text content_source
    text content_html
    text visibility "public | followers | wall_only"
    uuid reply_to_post_id FK
    uuid reply_to_comment_id FK
    text forgotten_source
    timestamptz created_at
    timestamptz edited_at
    timestamptz deleted_at
  }
  pending_posts {
    uuid id PK
    uuid user_id FK
    uuid draft_id UK "one per person"
    text wall
    jsonb input "the post's fields"
    jsonb files "paths under to_process/"
    smallint attempts
    timestamptz sent_at
    timestamptz created_at
  }
  published_drafts {
    uuid user_id PK, FK
    uuid draft_id PK
    uuid pending_id
    text wall
    timestamptz created_at
  }
  post_media {
    uuid post_id PK, FK
    smallint position PK "0-9"
    uuid media_id FK
  }
  media {
    uuid id PK
    uuid owner_actor_id FK
    text kind "avatar | cover | post_image | sticker | post_video"
    text mime
    integer width
    integer height
    bigint size
    integer duration_ms
    text blurhash
    text alt_text
    text storage_key "ours, or"
    text remote_url "another server's"
    timestamptz created_at
  }
  post_reactions {
    uuid post_id PK, FK "a comment"
    uuid actor_id PK, FK
    text emoji "one RGI emoji"
    text uri UK "EmojiReact id"
    timestamptz created_at
  }
```

### Stickers

`sticker_packs.owner_actor_id` identifies a person or group. `stickers` stores display order, captions and references to `media`. `sticker_collections` stores each person’s ordered collection. A sticker sent from or to another server is a copied picture (`posts.sticker_media_id`). Visibility is checked when opening, collecting or sending. Visibility changes, `removed_at` and `deleted_at` leave sent stickers visible. An administrator’s permanent takedown clears `posts.sticker_id` on posts and comments and deletes the files.

### Photo albums

```mermaid
erDiagram
  actors ||--o{ photo_albums : "owner_actor_id"
  photo_albums ||--o{ album_photos : "album_id"
  media ||--o| album_photos : "media_id"
  media |o--o{ photo_albums : "cover_media_id"
  photo_albums {
    uuid id PK "UUIDv7"
    uuid owner_actor_id FK
    text title "up to 100"
    text description "up to 500"
    uuid cover_media_id FK
    uuid source_id "other servers: its id there"
    text cover_source "other servers"
    timestamptz created_at
    timestamptz updated_at
  }
  album_photos {
    uuid media_id PK, FK
    uuid album_id FK
    uuid source_id "other servers: its picture there"
    text caption "up to 500"
    timestamptz added_at
  }
```

### Groups and follows

```mermaid
erDiagram
  actors ||--o| groups : "actor_id"
  actors |o--o{ groups : "created_by_actor_id"
  actors ||--o{ group_members : "group_actor_id, member_actor_id"
  actors ||--o{ follows : "follower_actor_id"
  actors ||--o{ follows : "followed_actor_id"
  actors {
    uuid id PK
    text type
    text username
    text domain
  }
  groups {
    uuid actor_id PK, FK
    text_array topics "up to 5"
    text join_policy "open | request | invite"
    text post_policy "members | admins"
    uuid created_by_actor_id FK
    timestamptz updated_at
  }
  group_members {
    uuid id PK
    uuid group_actor_id FK
    uuid member_actor_id FK
    text role "member | moderator | admin | owner"
    text status "active | pending | invited | banned"
    timestamptz joined_at
    uuid origin_id "its id on the group's server"
    text origin_role "its role on the group's server"
    int revision
    timestamptz created_at
    timestamptz updated_at
  }
  follows {
    uuid id PK
    uuid follower_actor_id FK
    uuid followed_actor_id FK
    text status "pending | accepted"
    text uri "the Follow activity"
    timestamptz created_at
    timestamptz updated_at
  }
```

### Encrypted messages

Private messages are encrypted on people's devices, so these tables hold nothing the server can read: public keys, sealed secrets, ciphertext and who talks to whom ([what that protects](./encrypted-messages)).

```mermaid
erDiagram
  actors ||--o{ e2ee_accounts : "actor_id"
  actors ||--o{ e2ee_trust_marks : "owner_actor_id, subject_actor_id"
  actors ||--o{ conversations : "actor_low_id, actor_high_id"
  actors ||--o{ blocks : "blocker_actor_id, blocked_actor_id"
  conversations ||--o{ conversation_participants : "conversation_id"
  conversations ||--o{ conversation_keys : "conversation_id"
  conversations ||--o{ messages : "conversation_id"
  conversations ||--o{ message_attachments : "conversation_id"
  messages ||--o{ message_attachments : "message_id"
  messages ||--o{ message_reactions : "message_id"
  actors ||--o{ message_reactions : "actor_id"
  messages ||--o{ message_reaction_removals : "message_id"
  actors ||--o{ message_reaction_removals : "actor_id"
  conversation_keys ||..o{ messages : "key_id"
  messages ||..o{ conversation_participants : "last_message_id, last_read_message_id"
  actors {
    uuid id PK
    text username
    text domain "NULL = local"
    text uri UK
  }
  e2ee_accounts {
    uuid actor_id PK, FK
    integer key_version PK
    bytea signing_key "1984 bytes"
    bytea encryption_key "1216 bytes"
    bytea signature "3373 bytes"
    boolean current "one per actor"
    bytea recovery_salt "local, current"
    bytea recovery_bundle "local, current"
    timestamptz fetched_at "remote"
    timestamptz created_at
  }
  e2ee_trust_marks {
    uuid owner_actor_id PK, FK
    uuid subject_actor_id PK, FK
    integer key_version PK
    bytea mark "32 bytes"
    timestamptz created_at
  }
  conversations {
    uuid id PK
    uuid actor_low_id FK
    uuid actor_high_id FK
    uuid opened_by_actor_id FK
    timestamptz accepted_at
    timestamptz declined_at
    integer message_retention_minutes
    timestamptz message_retention_chosen_at
    timestamptz created_at
  }
  conversation_participants {
    uuid conversation_id PK, FK
    uuid actor_id PK, FK
    uuid last_message_id
    uuid last_read_message_id
    text catch_up_cursor
    timestamptz catch_up_asked_at
    boolean catch_up_discard
  }
  conversation_keys {
    uuid id PK
    uuid conversation_id FK
    uuid creator_actor_id FK
    integer creator_key_version
    jsonb envelope
    timestamptz created_at
  }
  messages {
    uuid id PK
    uuid conversation_id FK
    uuid sender_actor_id FK
    uuid client_id
    uuid key_id
    bytea ciphertext "NULL once deleted"
    text uri UK
    boolean undelivered
    timestamptz created_at
    timestamptz deleted_at
    timestamptz expires_at
    integer retention_minutes
  }
  message_attachments {
    uuid id PK
    uuid conversation_id FK
    uuid uploader_actor_id FK
    uuid message_id FK
    text storage_key UK
    integer byte_size
    uuid remote_id
    timestamptz created_at
  }
  message_reactions {
    uuid message_id PK, FK
    uuid actor_id PK, FK
    uuid id
    uuid key_id
    bytea ciphertext "284 bytes"
    text uri UK
    boolean undelivered
    timestamptz published_at
  }
  message_reaction_removals {
    uuid message_id PK, FK
    uuid actor_id PK, FK
    timestamptz removed_before
  }
  blocks {
    uuid id PK
    uuid blocker_actor_id FK
    uuid blocked_actor_id FK
    timestamptz created_at
  }
```

### Group chats

[Encrypted group chats](./encrypted-messages#group-chats) are kept on their owner's server, in the `group_chat*` tables. The two `remote_group_*` tables are for people here in groups kept on other servers.

```mermaid
erDiagram
  actors ||--o{ group_chats : "owner_id"
  actors ||--o{ group_chat_members : "actor_id"
  actors ||--o{ group_chat_keys : "creator_id"
  actors ||--o{ group_chat_key_wraps : "actor_id"
  actors ||--o{ group_chat_messages : "sender_id, subject_id"
  actors ||--o{ group_chat_reactions : "actor_id"
  actors |o--o{ group_chat_attachments : "uploader_id"
  actors ||--o{ remote_group_chats : "actor_id, owner_id"
  group_chats ||--o{ group_chat_members : "chat_id"
  group_chats ||--o{ group_chat_keys : "chat_id"
  group_chats ||--o{ group_chat_messages : "chat_id"
  group_chats |o--o{ group_chat_attachments : "chat_id"
  group_chat_keys ||--o{ group_chat_key_wraps : "key_id"
  group_chat_keys ||--o| group_chat_profiles : "key_id"
  group_chat_messages ||--o{ group_chat_reactions : "message_id"
  group_chat_messages |o--o{ group_chat_attachments : "message_id"
  group_chats {
    uuid id PK
    uuid group_id UK
    uuid owner_id FK
    integer roster
    integer profile_number
    integer profile_key_version
    timestamptz created_at
  }
  group_chat_members {
    uuid chat_id PK, FK
    uuid actor_id PK, FK
    text state "invited, member"
    integer key_version
    jsonb invite
    bytea invite_profile
    timestamptz created_at
    uuid joined_after
    uuid last_read_message_id
    boolean muted
    uuid preference_id
  }
  group_chat_keys {
    uuid id PK
    uuid chat_id FK
    uuid creator_id FK
    integer roster
    jsonb envelope
    timestamptz created_at
  }
  group_chat_key_wraps {
    uuid key_id PK, FK
    uuid actor_id PK, FK
    integer key_version
    bytea wrap "1180 bytes"
  }
  group_chat_profiles {
    uuid key_id PK, FK
    integer number
    bytea ciphertext
  }
  group_chat_messages {
    uuid id PK
    uuid chat_id FK
    uuid sender_id FK
    text kind
    uuid client_id
    uuid key_id
    bytea ciphertext "NULL once deleted"
    uuid subject_id FK
    jsonb proof
    timestamptz created_at
    timestamptz deleted_at
    timestamptz expires_at
  }
  group_chat_reactions {
    uuid message_id PK, FK
    uuid actor_id PK, FK
    uuid key_id
    bytea ciphertext "3657 bytes"
    timestamptz reacted_at
  }
  group_chat_attachments {
    uuid id PK
    uuid chat_id FK
    uuid uploader_id FK
    uuid message_id FK
    text storage_key UK
    integer byte_size
    timestamptz created_at
  }
  remote_group_chats {
    uuid actor_id PK, FK
    uuid chat_id PK
    uuid owner_id FK
    uuid group_id
    jsonb standing
    jsonb invite
    jsonb profile
    uuid preference_id
    timestamptz said_at
    timestamptz asked_at
  }
  remote_group_files {
    uuid owner_id PK
    uuid id PK
    uuid uploader_id
    text storage_key UK
    integer byte_size
    timestamptz used_at
  }
```

## Tables

### `actors` and `actor_keys`

| Column | Notes |
| --- | --- |
| `type` | `person` or `group` |
| `username`, `domain` | Local: `domain` is `NULL`. Unique per server, case ignored |
| `uri`, `inbox_url`, `shared_inbox_url` | ActivityPub id and inboxes; for local actors they are built by `InstanceUrls` and never change |
| `display_name`, `summary` | Shown name and bio (a group's name and description); a remote actor's bio is kept as plain text |
| `verified` | A local person this server's administrators vouch for: a check mark after their name. Set by administrators on the Moderation page ([Operations](/self-hosting/operations#administrators-and-moderation)); the database refuses it for groups and remote actors |
| `public_key_pem` | A remote actor's key, as last fetched |
| `icon_url`, `image_url`, `document_read_at` | Where a remote actor's avatar and cover are, as its document said when it was last read (`document_read_at`). The copies here are a person's `profile_appearance` and a group's `remote_groups` |

`actor_keys` holds a local actor's two key pairs, `rsa` (HTTP Signatures) and `ed25519` (Object Integrity Proofs), keyed by `(actor_id, algorithm)`. Fedify numbers keys by position, so the RSA pair stays first. Their public ids are listed in [`docs/urls.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md#keys).

### `users` and `refresh_tokens`

`users` is a local account: `email` (stored lower-case, unique), `password_hash`, `locale` (`en` or `uk`), `email_verified_at` and `disabled_at`. `actor_id` is unique, one account per person actor, and can't be deleted while the account exists (`ON DELETE RESTRICT`).

Moderation lives on the account too. `role` is `user` or `admin`: an administrator sees the Moderation page. `disabled_at` is a ban: no sign-in until an administrator lifts it. `blocked_until` and `block_reason` are a block for a while, set together: until that time the person can't sign in and reads the reason when they try; once it has passed, the block is over (the columns stay until the next moderation action). The reason is 1 to 500 characters. `session_generation` goes up with every block and ban: each access and refresh token carries the generation it was issued under (its `gen` claim), and one from an older generation is refused, also once the block or ban is lifted, so those sign-ins stay ended.

### `moderation_actions`

A log of what administrators did: one row per block, unblock, ban, unban, verification and its removal, with the reason and end of a block. The app writes a row in the same transaction as the change and never reads the table to decide anything: the state is on `users` and `actors`. `target_actor_id` points at an actor (`ON DELETE CASCADE`), so a group can be a target later; `moderator_actor_id` is the administrator's person, empty once that actor is gone. New kinds of action come with a migration that widens `moderation_actions_action_check`.

`refresh_tokens` stores only a hash of each refresh token. Tokens of one sign-in share a `family_id`; each refresh marks the old token `used_at` and issues a new one. A token used twice means it leaked, so the whole family is revoked (`refresh_token_family_revocations`). `expires_at` limits one token (7 days by default), `family_expires_at` the whole sign-in (30 days). A scheduled job deletes expired rows.

`client` says whose sign-in it is: the web app's (`web`) or the phone app's (`app`). A phone app's ends after 90 days without use (`APP_SIGN_IN_TTL`) and has no other end, so its `family_expires_at` moves with each refresh. And a phone that never got the answer to a refresh can repeat it, while the new token is unused.

### `blocked_domains`

The servers this one doesn't talk to: nothing they sign is taken, nothing is sent to them or fetched from them (`FederationBlocks`). A row is a rule in canonical form: a domain, lower case, Unicode names as punycode, covering itself and every name under it (`ru` covers `ru` and every `*.ru`), or an IP address, covering that address alone. Administrators add and remove rules on the Moderation page; the migration that creates the table adds `ru`. Nothing else points at it: what is stored from a blocked server stays.

### `instance_settings`

What administrators set for the whole server in the app, in one row at most: its key, `singleton`, can only be `true`. `rules` are the server's rules, one an entry, in order, without numbers; people accept them when they sign up. No row, or an empty list, means that none are published, and signing up asks to accept none. Who accepted which rules isn't recorded.

### `profiles`, `profile_appearance`, `profile_settings`

Three one-to-one tables keyed by `actor_id`, split by who reads them and how often they change:

| Table | Holds |
| --- | --- |
| `profiles` | `links` (up to 4, JSON array), `location`, `music` (up to 500 characters) and `quote` (up to 300), `birth_date` and its own `birth_date_visibility` (`only_me`, `signed_in`, `everyone`) |
| `profile_appearance` | `accent` (`sand`, `oak`, `grey_wood`, `beige`), `cover_pattern` (`weave`, `stripes`, `none`), `avatar_media_id`, `cover_media_id`, `layout` (the page's blocks in order: `about`, `links`, `groups`, `music`, `quote`, `wall`; `music` or `quote` left out is shown to its owner only). Groups have a row too, and remote people once a picture of theirs is copied: `avatar_source` and `cover_source` keep the address each copy came from, so a picture is copied again only when its address changes |
| `profile_settings` | `profile_visibility` (`everyone`, `signed_in`, `friends`) and `wall_policy`: who may post on the wall (`owner_only`, `signed_in`, `nobody_else`) |

### `posts` and `post_media`

| Column | Notes |
| --- | --- |
| `id`, `uri` | UUIDv7, and the permanent federated address `{INSTANCE_URL}/posts/{id}` |
| `author_actor_id` | Who wrote it |
| `wall_actor_id` | Whose wall it is on: the author's own, another person's, or a group's |
| `content_source`, `content_html` | The text as written, and safe HTML made from it (everything escaped, only http(s) links) |
| `visibility` | `public`, `followers` or `wall_only` |
| `reply_to_post_id` | For a comment, the post it is under |
| `reply_to_comment_id` | For a comment that answers another, that one, under the same post. One deleted since keeps its row and is shown as none |
| `forgotten_source` | For a copy of what someone here wrote in a group of another server, forgotten once nobody here is a member: their words, to bring it back with. Null otherwise |
| `edited_at`, `deleted_at` | Deleting erases the text and media but keeps the row, so the federated id can answer that the post is gone |

The wall index is `(wall_actor_id, id DESC) WHERE deleted_at IS NULL`: a page of a wall is `WHERE wall_actor_id = ? AND id < :cursor ORDER BY id DESC`, and stays stable while new posts arrive.

Who may read a post is decided in one place for queries, `whereVisible()` in `src/posts/post-visibility.ts`, and in `PostPolicy` for a single post.

`post_media` attaches up to 10 pictures and videos to a post, at most 4 of them videos, in order (`position` 0 to 9).

### `pending_posts`

A post with photos or videos waits here until its files are processed ([how](./architecture#photos-and-videos-of-posts)): `wall` and `input` are what its author sent, `files` the uploads, `attempts` the tries so far. The row goes once the post is published, taken back or failed. A failed one leaves a `post_failed` notification, with the post's text in `failed_post_text` and the reason in `failure`. `sent_at` is set once a post for a group on another server is sent there; its author can't take it back after that.

### `published_drafts`

A pending post that was published, kept a week by its `user_id` and `draft_id`: the same draft sent again after a lost answer is answered as accepted and isn't posted twice. `pending_id` and `wall` are those of the `pending_posts` row.

### `post_reactions`

One emoji reaction per person and comment (`post_id` is always a comment: top-level posts take none). `emoji` is one RGI emoji, at most 64 bytes; another replaces it. `uri` is the reaction's `EmojiReact` id between servers: ours for a local person on a comment of another server, theirs for a person of another server, empty otherwise. The comment shows up to 20 emoji with their counts, and the viewer's own beyond them (`post_reactions_post_id_emoji_idx`); who gave which is paged by actor. Deleting a comment deletes its reactions.

### `photo_albums` and `album_photos`

A person keeps up to 100 albums of up to 200 photos each. `photo_albums` has the `title` (up to 100 characters), an optional `description` (up to 500) and an optional `cover_media_id`; with no cover chosen, the newest photo stands in. `album_photos` puts one picture (`media` of kind `post_image`) in one album, with an optional `caption` (up to 500) and `added_at`, which orders the album. A picture is in at most one album, and one already attached to a post can't be added.

Albums of people on other Pletyvo servers are kept in the same tables, as their server lists them. `photo_albums.source_id` is the album's id there (one row per owner and id), and `cover_source` the address its cover copy came from. `album_photos.source_id` is the id of the photo's picture there (once per album). Both are empty for albums here. Such an album is shown only when its owner's server lists it for the viewer, and nobody here can change it.

Taking a photo out of its album, or deleting the album, leaves the picture attached nowhere, and the scheduled job deletes it. A profile's photo count is its album photos plus the pictures in its own posts on its own wall that the viewer may see.

### `groups` and `group_members`

A group is an actor of type `group`: its slug, name and description stay in `actors`, its look in `profile_appearance`. The `groups` row adds `topics` (up to 5, with a GIN index for search), `join_policy` (`open`, `request`, `invite`), `post_policy` (`members`, `admins`) and `created_by_actor_id`.

`group_members` has one row per actor and group, with a `role` (`member`, `moderator`, `admin`, `owner`) and a `status` (`active`, `pending`, `invited`, `banned`). Only active members carry a role above `member`, and every active member has `joined_at`. `revision` goes up with each change of either. In a copy of a membership in a group on another server, `role` stays `member` and `origin_role` holds the role there: it is shown, and no rule here goes by it except which requests to join are shown.

`groups.hidden_from_search` keeps a group out of group search, topic counts and post search for anyone but its members. A `group_members` row's group is any group's actor (`group_actor_id` points at `actors`): a group here, or one on another Pletyvo server whose members here keep their copy of the membership. `remote_groups` keeps a small card of each such group while someone here is in touch with it: `rules`, `topics`, `join_policy`, `post_policy`, `accent`, `cover_pattern`, copies of its avatar and cover (with where they came from, `avatar_source`, `cover_source`), `members` and `refreshed_at`. Such a copy has its id on the group's server (`origin_id`) and that server's `revision`; `ended_group_memberships` keeps, per group and person here, the newest id known to have ended, so late news of it changes nothing. `remote_stickers` keeps, per group and sticker there, the copy here of its picture. `relayed_writes` keeps the drafts sent between the two servers by their ids, so one sent again is posted once; an hourly job clears old ones.

### `media`

One row per uploaded or remote picture or video: `owner_actor_id`, `kind` (`avatar`, `cover`, `post_image`, `sticker`, `post_video`), `mime`, `width`, `height`, `size`, `blurhash` and `alt_text`; a video also has `duration_ms`, and its poster lies beside it. Exactly one of `storage_key` (a file we store) or `remote_url` (a picture on another server) is set. Uploads that no post, profile or album uses are deleted by a scheduled job.

### `follows`

Who follows whom, between any two actors, local or remote: `status` is `pending` or `accepted`, and `uri` is the id of the `Follow` activity, so an `Undo` can find it. An actor can't follow itself.

### `e2ee_accounts` and `e2ee_trust_marks`

`e2ee_accounts` holds people's key records for encrypted messages, for people here and on other servers alike: one row per person and key version, with the signing key (Ed25519 and ML-DSA-65), the encryption key (ML-KEM-768 with X25519) and the record's signature, exactly as the person's device made them. One version per person is `current` (`e2ee_accounts_current_key`). No version is ever removed: chat keys were signed under old ones and must stay checkable.

A local person's current row also holds `recovery_salt` and `recovery_bundle`: their root secret, sealed on their device under their recovery key. The server can't open it. A row of a person on another server has `fetched_at` instead and never a bundle.

`e2ee_trust_marks` is what a local person's devices remember of someone's keys: for `subject_actor_id` and a `key_version`, a 32-byte mark only the owner's devices can make or check. Starting over with new keys deletes the owner's marks, which were made under the old root secret.

### `conversations` and `conversation_participants`

A conversation is two actors, stored in a fixed order (`actor_low_id < actor_high_id`, unique), with who opened it. `accepted_at` makes it a chat, `declined_at` a declined request, and neither a request that waits. When both people are on this server they share the row, its keys and its messages. When one is elsewhere, each server keeps its own copy.

`conversation_participants` has one row per local person in a conversation: `last_message_id` (the last message they see, which orders their list; a conversation with none is in no list; when it expires, the job that deletes it points at the newest one left) and `last_read_message_id`. With a person on another server it also keeps how far the catch-up has read that server's outbox (`catch_up_cursor`), when it last asked (`catch_up_asked_at`), and whether the next run only moves past what was sent meanwhile (`catch_up_discard`, set when a block is taken back or a declined request reopened).

### `conversation_keys`, `messages` and `message_attachments`

`conversation_keys` keeps chat key envelopes as devices made them (`envelope`, JSON of at most 16 KiB): the key wrapped to both people and signed by its creator, under the creator's `creator_key_version`. Its `id` is the key id messages name. A conversation gets a new one when either person starts over with new keys; the old ones stay, for the history.

`messages` has one row per message. The `id` gives the order and the paging. `client_id` is the id the sender's device gave it: unique per conversation and sender, so a repeated send answers the same row, while the row is there. `key_id` has no foreign key, because between servers a message may arrive before its chat key. `ciphertext` is at most 32768 bytes; `uri` is the message's permanent id between servers, unique, so a second delivery is dropped. `undelivered` marks a message sent while its receiver had blocked the sender or declined the request: only its sender ever sees it. When a request from another server is declined, its messages are marked so too and emptied (no ciphertext, `deleted_at` set); the rows stay, until their time is up, so that accepting it later can name its first message. A deleted message keeps its row with `deleted_at` set and no ciphertext, so a device that was away learns of the deletion. `expires_at` is set when the row is stored, from its conversation's `message_retention_minutes` (null: kept, also in every conversation from before there was a retention; a new conversation takes `DEFAULT_MESSAGE_RETENTION`). `message_retention_chosen_at` says when someone in the chat chose that value, here or on the other server (null: it is a server's default); between servers the newest choice wins. A job deletes expired rows every minute, tombstones and undelivered ones too, with their files (`messages_expires_at_idx`, partial). A message that changed the retention carries the value it set in `retention_minutes` (0: deleting turned off): its ciphertext says the same to the two people, and this is what servers read and pass on.

`message_reactions` has one row per person and message: an emoji sealed on that person's device, which the server can't read. `key_id` names the chat key it is under, the one in use when it was given (not necessarily the message's); `ciphertext` is always 284 bytes. `uri` is its id between servers, and `published_at` says which of two reactions of one person is the newer: an older one that arrives later is dropped. `undelivered` marks a reaction given while the other person had blocked who reacted: only they see it, as with a message. Rows go with their message. `message_reaction_removals` keeps, per person and message, until when another server said that person's reactions were taken back (an `Undo`'s time): a reaction of theirs from no later than that, handled late because it was tried again, stays out. Rows go with their message.

`message_attachments` has one row per encrypted file: uploaded here, or announced by a message from another server. `message_id` is empty until a message takes the upload, and uploads that none took within a day are deleted every hour. `storage_key` is where this server keeps the ciphertext (`e2ee/` and 64 random hex characters); it is empty for a file still on its sender's server only, which is fetched when someone first opens it (`remote_id` is its id there). `byte_size` is the encrypted size.

### `group_chats` and `group_chat_members`

`group_chats` has one row per encrypted group chat of someone here (`owner_id`). `group_id` is the owner's device's own id for it, which everything signed in the group names. `roster` is the number of its list of people and goes up with each change of it. `profile_number` counts the changes of the name and picture, and `profile_key_version` is the owner's key version they are signed under. The name itself is nowhere in this table.

`group_chat_members` has one row per person, `invited` or `member`. `key_version` is the version of their keys they are in with. `invite` is the owner's signed invitation, and `invite_profile` the name and picture sealed to the person, until they join. `joined_after` is the newest message when they last joined: they are given only what came later. A muted group (`muted`) sends no pushes. `preference_id` names the row in a push that waits: it is a new one each time `muted` changes, so a push from before is dropped.

### `group_chat_keys`, `group_chat_key_wraps` and `group_chat_profiles`

`group_chat_keys` keeps the signed envelopes of chat keys: `envelope` names each person and their key version, and `roster` is the number of the list it was made for. The key itself, sealed for each person, is in `group_chat_key_wraps`, a row a person, so a device loads only its own. `group_chat_profiles` holds the name and picture under a chat key, padded: whoever makes a new key puts them under it, as the owner signed them. Keys of an older list that no message, reaction or name uses are deleted once they are over a day old.

### `group_chat_messages`, `group_chat_reactions` and `group_chat_attachments`

`group_chat_messages` has the messages and the lines between them, told apart by `kind`: `message`, or `created`, `joined`, `left`, `removed`, `renamed` and `new_keys`. A line has no ciphertext. `subject_id` is whom it is about, and `proof` the signature that shows it, where there is one. The rest is as in `messages`: a deleted message keeps its row without ciphertext, and expired rows are deleted every minute. `expires_at` comes from `DEFAULT_MESSAGE_RETENTION`.

`group_chat_reactions` has one row per person and message. `group_chat_attachments` has one per encrypted file. Its links to the chat, the message and the uploader become empty when those go, and the job then deletes the file and the row. So no file is left in the storage without a row that names it, also when a person or a group is deleted.

### `remote_group_chats` and `remote_group_files`

`remote_group_chats` has one row per person here and group chat elsewhere: what the group's server last said of where they stand (`standing`: invited or in, muted, unread, the newest message), when it said so by its own clock (`said_at`; anything older is ignored), and when it was last asked (`asked_at`). `invite` and `profile` are the invitation and the sealed name, for the list. No message and no key of such a group is kept here.

`remote_group_files` names the encrypted files of those groups that this server has for the moment: one somebody here is sending, until the group's server has fetched it, or a copy of one somebody here opened. They are deleted a day after they were last asked for.

### `blocks`

Who blocked whom, and when. In this version a block stops messages only.

::: warning Removing an account
Every actor column of these tables is `ON DELETE CASCADE`, but the rows only point at the encrypted files in the storage. Nothing deletes an actor today. Whatever removes an account later must first delete the stored files of that actor's conversations (`message_attachments.storage_key`, with `OpaqueFiles.delete()`), or they stay in the storage with nothing left that names them.
:::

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
| `PhotoAlbums` | `photo_albums`, `album_photos` |
| `E2eeAccounts` | `e2ee_accounts`, `e2ee_trust_marks` |
| `Conversations` | `conversations`, `conversation_participants`, `conversation_keys`, `messages`, `message_attachments`, `blocks` |
| `MuteMessagePushes` | `message` among the pushes a person can turn off (`notification_settings.muted_types`) |
| `MessageReactions` | `message_reactions` |
| `CommentReactions` | `post_reactions`; the `reaction` notification, which a person can turn off |
| `MessageReactionRemovals` | `message_reaction_removals` |
| `MembershipIds` | `ended_group_memberships`; `origin_id` and `revision` of `group_members` |
| `CommentReplies` | `reply_to_comment_id` of `posts` |
| `OriginRole` | `origin_role` of `group_members` |
| `ForgottenWords` | `forgotten_source` of `posts` |
| `GroupChats` | `group_chats`, `group_chat_members`, `group_chat_keys`, `group_chat_key_wraps`, `group_chat_profiles`, `group_chat_messages` |
| `GroupChatExtras` | `group_chat_reactions`, `group_chat_attachments` |
| `RemoteGroupChats` | `remote_group_chats`, `remote_group_files` |
| `AppSignIns` | `client` of `refresh_tokens` |

To change the schema, write a new migration by hand in `src/database/migrations/` (SQL with explicit constraint names), update the entities, then check:

```sh
pnpm migration:run
pnpm migration:revert
pnpm migration:run
pnpm build && pnpm typeorm migration:generate src/database/migrations/x --dr   # must report no changes
```

In development the app applies pending migrations at startup. In production they run as a release step (`DB_RUN_MIGRATIONS=false` and the `migrate` service in `deploy/compose.yaml`).
