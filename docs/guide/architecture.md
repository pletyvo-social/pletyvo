# Module architecture

This page describes the backend in `apps/backend`: its NestJS modules, what each one owns, and how they depend on each other. The web app's logic, which lives in packages, is in [What the apps share](#what-the-apps-share). The source is the authority: `src/app.module.ts` lists the modules, and each module's `*.module.ts` says what it imports and exports.

## Two faces of one server

The same process answers two kinds of clients:

| | Client API | Federation |
| --- | --- | --- |
| Who calls it | Pletyvo's web app and phone app | Other servers (Pletyvo, Mastodon, ...) |
| Where | `/api/v1/...` (URI versioning) | The root: `/users/:name`, `/groups/:slug`, `/posts/:id`, `/inbox`, `/.well-known/*`, `/nodeinfo/2.1`, `/e2ee/*`, `/group-members-api/*`, `/people-api/*`, `/group-chats-api/*` |
| Handled by | Nest controllers | [Fedify](https://fedify.dev), mounted as middleware ahead of Nest's body parsers |
| Auth | Bearer access token. The web app's refresh token is in an HttpOnly cookie, the phone app's in the JSON bodies of `/auth/app/*` | HTTP Signatures and Object Integrity Proofs, checked by Fedify |
| Format | JSON, described in `docs/openapi.yaml` | ActivityStreams JSON-LD |

So `/posts/:id` is a post's permanent federated id, and `/api/v1/posts/:id` is the same post for Pletyvo's apps. Controllers outside the API (federation pages, media files, and the `/e2ee/*` addresses one Pletyvo server asks another for [encrypted messages](#encrypted-messages), where Nest checks the request's signature with Fedify) are marked `VERSION_NEUTRAL` to stay at the root. The full list of federated addresses is in [`docs/urls.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md).

## Background work

Besides answering requests, an instance does background work: the outbox's relay hands what other servers must be told to Fedify's queue ([Delivery through the outbox](#delivery-through-the-outbox)), the queue's tasks deliver activities and process the ones received, the push queue's sends Web Push, the `remote-actor-pictures` queue's copy here the avatars of people and groups of other servers, the `remote-post-pictures` queue's the pictures of their posts, the `friend-walls` queue's the newest posts of new friends there ([People across Pletyvo servers](#people-across-pletyvo-servers)), the `pending-posts-photos` and `pending-posts-videos` queues' process the photos and videos of new posts ([Photos and videos of posts](#photos-and-videos-of-posts)), and `@Cron()` jobs clean up (old uploads, notifications, refresh tokens, dead letters). `BACKGROUND_JOBS` decides where it runs (`src/common/background-jobs.ts`):

- `true`, the default: the instance does all of it. One backend is a whole install.
- `false`: the instance answers HTTP only. It still records the work (outbox messages in Postgres, queued activities and pushes in Redis), and stops its scheduled jobs at start. Workers, the same image with `true`, do the work; one or more, sharing it. Nothing is lost while no worker runs: the work waits until one starts.

Where they run, the consumers (federation's queue, the push sender, the copiers of remote pictures) ride out Redis outages by themselves. One that stops for good while the instance runs (Redis unreachable as it starts) ends the process, after a shutdown of at most 30 s, and Docker or systemd starts it again (`ConsumerFailures`): an instance that is up is one whose consumers work.

## Modules

```mermaid
flowchart TD
  Posts[PostsModule] --> Groups[GroupsModule]
  Posts --> Profiles[ProfilesModule]
  Groups --> Profiles
  Auth[AuthModule] --> Profiles
  Auth --> Users[UsersModule]
  Federation[FederationModule] --> Profiles
  Federation --> Follows[FollowsModule]
  Profiles --> Actors[ActorsModule]
  Profiles --> Media[MediaModule]
  Actors --> Instance[InstanceModule]
  Media --> Instance
  Messages[MessagesModule] --> Federation
  Messages --> Conversations[ConversationsModule]
  GroupChats[GroupChatsModule] --> Messages
  Federation --> Conversations
  Conversations --> E2ee[E2eeModule]
  Conversations --> Follows
  Conversations --> Media
  E2ee --> Actors
  Moderation[ModerationModule] --> Profiles
  Federation --> Blocks[FederationBlocksModule]
  Blocks --> Instance
```

The diagram shows the domain modules; arrows point from a module to the modules it imports, leaving out imports already reached through another arrow (`PostsModule`, for one, also imports `ActorsModule`, `MediaModule` and `InstanceModule`). The infrastructure modules are global and listed in the table below. Dependencies go one way: no module imports one that imports it, only `GroupChatsModule` imports `MessagesModule`, and `ActorsModule`, `UsersModule`, `FollowsModule` and `InstanceModule` import no other domain module.

### Infrastructure

| Module | Folder | What it does |
| --- | --- | --- |
| `ConfigModule` | `src/config` | Reads environment variables and checks them with Zod (`env.schema.ts`). Code reads them through `ConfigService<Env, true>`, never `process.env`. |
| `I18nModule` | `src/i18n` | English and Ukrainian catalogs for every error and email text. |
| `DatabaseModule` | `src/database` | The TypeORM connection (`dataSourceOptions()`, shared with the CLI and tests) and the hand-written migrations. |
| `DatabaseOutboxModule` | `src/database/outbox.module.ts` | The transactional outbox (`@nestjs/outbox`) in the same database: what other servers must be told, recorded with the change and handed on after the commit ([below](#delivery-through-the-outbox)). |
| `ActivityLogModule` | `src/common/activity-log.ts` | `ActivityLog.record()`: one log entry per action people take, with ids only. |
| `AuthenticationModule`, `AuthorizationModule` | `src/auth` | Nest's global guards: the first sets the signed-in user from the access token, the second runs `@Can()` policies. |
| `RateLimitModule` | `src/rate-limit` | `@nestjs/throttler`: a soft limit per user or per IP, and stricter ones for sign-in, group creation, uploads and asking other servers about an address (`@ThrottleAddress()`, counted only for requests that name one). |
| `HealthModule` | `src/health` | `GET /api/v1/health` for load balancers; answers 503 while shutting down. |

Global guards run in import order: authentication sets the user, authorization reads it, and the rate limiter counts per user.

Shared pieces that aren't modules live in `src/common`: `AppException` and the error filter (every error is `{ statusCode, errorCode, message, issues? }`), the Zod validation pipe, `newId()` for UUIDv7 ids, and the clock.

### Domain

| Module | Folder | Owns | Routes (`/api/v1`) |
| --- | --- | --- | --- |
| `InstanceModule` | `src/instance` | `instance_settings`: the server's rules, which administrators write on the Moderation page's Rules tab (`ServerRules`). What the app needs to know before anyone signs in, those rules among it. `InstanceUrls`: the only place that builds canonical addresses; the rules for local names | `/instance`, `/admin/rules` |
| `ActorsModule` | `src/actors` | `actors`, `actor_keys`: people, groups and personas, local and remote, and their key pairs | none |
| `UsersModule` | `src/users` | `users`: local accounts, each tied to one person actor | none |
| `StickersModule` | `src/stickers` | Personal and group sticker packs, collections, access and takedowns | `/sticker-packs/*`, `/stickers/*` |
| `AuthModule` | `src/auth` | `refresh_tokens`: registration, sign-in, token refresh with rotation and reuse detection, sessions; the phone app's sign-ins (`AppSignIns`), which last until 90 days go by without use and survive an answer lost on the way | `/auth/*` |
| `ProfilesModule` | `src/profiles` | `profiles`, `profile_appearance`, `profile_settings`, with `ProfilePolicy` | `/profiles/*`, through `ProfilesController` in `RemotePeopleModule` ([below](#people-across-pletyvo-servers)) |
| `GroupsModule` | `src/groups` | `groups`, `group_members`: creating groups, joining, roles, invitations, kicks and bans, a member list only moderators see (`members_hidden`), the pinned post, with `GroupPolicy` | `/groups/*` |
| `PersonasModule` | `src/personas` | `personas`: profiles people make for one group each, with `PersonaPolicy`; `PostAs`, who a post is written as | `/groups/{slug}/personas*`, `/personas/*` |
| `PostsModule` | `src/posts` | `posts`, `post_media`, `pending_posts`: walls, posts, the feed, posts waiting for their files, with `PostPolicy` | `/walls/*`, `/posts/*`, `/pending-posts/*`, `/feed` |
| `MediaModule` | `src/media` | `media`: uploads, re-encoding to WebP and MP4, local or S3 storage, cleanup of unused files | `/media`, `/uploads`, and files at `/media/*` |
| `FollowsModule` | `src/follows` | `follows`: who follows whom, local or remote | none yet |
| `FederationModule` | `src/federation` | Fedify: actors, outboxes, posts, inboxes (`Follow`, `Undo`), WebFinger, NodeInfo, delivery; encrypted messages to and from other Pletyvo servers | root paths |
| `E2eeModule` | `src/e2ee` | `e2ee_accounts`, `e2ee_trust_marks`: people's key records for encrypted messages, and what a person's devices remember of other people's keys | `/e2ee/account*` |
| `ConversationsModule` | `src/conversations` | `conversations`, `conversation_participants`, `conversation_keys`, `messages`, `message_attachments`, `blocks`: ciphertext, chat requests and blocks, cleanup of unused uploads | none |
| `MessagesModule` | `src/messages` | Nothing of its own: the client API of encrypted messages | `/e2ee/keys/*`, `/e2ee/trust/*`, `/conversations/*`, `/blocks/*` |
| `GroupChatsModule` | `src/group-chats` | `group_chats` and the other `group_chat_*` tables, `remote_group_chats`, `remote_group_files`: encrypted group chats, their people, keys, messages and files, here and for people of other servers | `/group-chats/*`, and `/group-chats-api/*` at the root |
| `ModerationModule` | `src/moderation` | `moderation_actions` (a log), and the moderation columns of `users`: this server's administrators block people for a while (with a reason they read at sign-in), ban and unban them, and verify them. Every route sits in one controller behind `AdminGuard`, which lets only accounts with `role = 'admin'` through; a test fails if a route under `/admin` goes without it | `/admin/*` |
| `FederationBlocksModule` | `src/federation-blocks` | `blocked_domains`: the servers this one doesn't talk to, by domain (`ru` covers every `*.ru`) or IP address, set by administrators on the Moderation page's Federations tab. `FederationBlocks.isBlocked(host)` answers from Redis (`domain:<host>`, 15 minutes, each answer at the rules version it was read at: a rule change voids every answer at once; this server's own host is never blocked). Checked both ways: an Express middleware ahead of Fedify and Nest refuses (403) a request whose signature's key id is on a blocked host, before the key is fetched; inbox listeners ignore an activity whose actor is; delivery hand-offs leave out blocked recipients; an interceptor on undici's global dispatcher, and a wrapper of the global `fetch` for requests with a dispatcher of their own (Fedify's public fetch pins addresses with its own undici `Agent`), fail every outgoing `fetch` to a blocked host, redirects included; looking up `@name@host` answers `FEDERATION_DOMAIN_BLOCKED`. What is already stored from such a server stays | `/admin/federation/blocks*` |

The writer’s account determines which stickers they can use, including when writing as a persona or group. Opening a pack shows its owner. Using a personal pack can reveal who is behind a persona.

## Conventions inside a module

A domain module follows the same layout:

| File | Role |
| --- | --- |
| `*.entity.ts` | TypeORM entities, matching the migrations exactly |
| `*.schemas.ts` | Zod schemas for request bodies, params and queries |
| `*.views.ts` | Zod schemas for response bodies, named with `.meta({ id })`; services return their inferred types |
| `*.controller.ts` | Thin controllers: every route has one `@ApiRoute()` (summary, access, status, errors), which also applies `@Public()` or optional authentication and the HTTP code |
| `*.service.ts` | The logic and the queries |
| `*.policy.ts` | Who may do what, used by `@Can()` and by services |
| `*.spec.ts`, `*.db-spec.ts` | Unit tests beside the code; database tests beside the code |

E2e tests of the HTTP contract live in `apps/backend/test/`.

## A request, step by step

Writing a post on someone's wall, `POST /api/v1/walls/olena/posts`:

1. **Authentication guard** reads the bearer token and sets the user (or answers 401).
2. **Rate limiter** counts the request for that user.
3. **Validation pipe** checks the body against the Zod schema in `post.schemas.ts` (400 `VALIDATION_FAILED` with translated issues).
4. **`PostsController`** calls `PostsService`.
5. **`WallsService`** finds the wall by name. People and groups share one namespace, so `olena` can be either; a person's wall follows their privacy settings, a group's wall the group's post policy.
6. **`PostPolicy`** decides whether this user may post there.
7. **`PostsService`** renders the text to safe HTML (`render-post.ts`), stores the post with a UUIDv7 id and its permanent `uri` and, in the same transaction, a `post.created` message in the outbox; after the commit it records `post.created` in the activity log and emits the `post.created` event.
8. The response body is shaped by `post.views.ts`.

## How a post reaches other servers

Posts don't call federation directly. `PostsService` records what other servers must be told in the outbox, in the transaction that saves the post, and `FederationModule` takes it from there once that commits:

```mermaid
sequenceDiagram
  participant Web as Web app
  participant Posts as PostsService
  participant Outbox as Outbox (nest_outbox)
  participant Delivery as FederationDelivery
  participant Queue as Fedify queue (Redis)
  participant Remote as Remote inboxes
  Web->>Posts: POST /api/v1/walls/:wall/posts
  Posts->>Outbox: save post and post.created { postId }, one commit
  Posts->>Web: 201 Created
  Outbox-->>Delivery: relay: @OnOutboxMessage(post.created)
  Delivery->>Queue: Create(Note) to followers
  Delivery-->>Outbox: handed off: message deleted
  Queue->>Remote: signed POST to each inbox
```

Edits send `Update` and deletions send `Delete` the same way (`post.edited`, `post.deleted`). Only `public` posts leave the server, and `followers` posts a person writes on their own wall, which go to their friends on other servers alone and are served at `/posts/:id` only to them, by a signed request. The queue lives in Redis, and its tasks run in the instances that do the [background work](#background-work); Fedify retries failed deliveries. Friendships with people on other servers go out the same way: `FriendFederation` turns a local person's `friend.*` changes into `Follow`, `Accept`, `Reject` and `Undo`, and `FollowActivities` sends what a change made by another server's activity answers (the `Accept` of a `Follow`, or the `Reject` or `Undo` that ends the other half of a friendship it ended). Likes too: `LikeFederation` sends a local person's like of a post or comment written on another server there, as a `Like`, and an `Undo` of that `Like` when they take it back. Comments are served at their `/posts/:id` address as replies (`inReplyTo`) to their post, when other servers may see the post, and go out the same way (`comment.created`, `comment.edited`, `comment.deleted`): to the post's own server when it was written there, otherwise to the servers the post went to.

Incoming activities take the other road: Fedify checks the signature, `InboxHandlers` handles `Follow` (of a person, a friend request they answer; of a group, accepted at once), `Accept`, `Reject` and `Undo`, `RemoteActorUpdates` takes the `Update` a person or group sends of their own profile and refreshes what is kept of them, `RemotePosts` stores the public posts of people someone here follows (`Create`, `Update` and `Delete` of a `Note`, kept as plain text; one that quotes a public post here is a share of it, as one made here, and its author is told), their friends-only posts when a friend of theirs is here (read by their friends alone, and deleted here once none is left), and replies to posts stored here from anyone who may read the post, when they are addressed to its readers: to everyone, or, under a friends-only post, to its author's followers, as Pletyvo sends comments under one (as comments under it; its author is told), and remote actors are stored in `actors` with a `domain`, so local code treats them like anyone else. What other servers send is validated with Zod (`remote-actor.ts`) before our code reads it.

### Delivery through the outbox

Every change here that another server must be told of (a post, comment, like or friendship change of a local person, a change of a local person's or group's profile, and the answers to what other servers sent) records a message in the outbox (`@nestjs/outbox`, its tables in the `nest_outbox` schema) in the transaction that makes the change, so the two commit together or not at all (`src/federation/federation-outbox.ts`). A message holds what to send (the change's ids, and its own id), not the activity: its handler (`FederationDelivery`, `FriendFederation`, `FollowActivities`, `LikeFederation`, `ActorFederation`) builds the activities when the message's turn comes, from what is stored then, so it sends nothing for what ended meanwhile, and nothing new from a person who hid their profile since.

- **Hand-off.** A relay runs in every instance that does the [background work](#background-work). `Outbox.notify()` after the commit wakes it at once, and it polls every second for the rest. It hands a message to its handler, which hands the activities to Fedify's queue, and deletes the message only once that worked.
- **Order.** Messages with the same key go one at a time, in the order their transactions committed, whichever instance recorded them: a pair of actors (friendship activities, both sides'), a post (its changes and its comments', so a reply never goes out before its post), a person's like of a post (a `Like` before its `Undo`), and a local person or group (the `Update`s of its document, so hiding a profile goes out after the edits made before it). A claim (`FOR UPDATE SKIP LOCKED`, under a lock) never takes a message while an earlier one of its key is unfinished, nor one another instance holds.
- **Time.** Each try of a hand-off gets 10 s. When it runs out, the relay counts the try as failed and moves on, but the try may still be running. It sends nothing more (each send checks its time first, and a remote fetch it makes is aborted), and a send it already had under way is waited for, in its instance, before any other send of its key there (`FederationHandOffs`). So, within an instance, a key's activities reach Fedify's queue in commit order. A message tried again may hand over once more what reached the queue already (with the same ids, which other servers drop), but always before anything that follows it in its key. Across instances the same holds, except in one case: a send held up in one instance past its 10 s (say by Redis) while the next try, on another instance, gets through. That send may then reach the queue after what follows it.
- **Failures.** A hand-off that fails, or runs out of time, is tried again later, waiting longer each time (from 1 s, doubling up to 10 min): 25 tries, over about one and a quarter to two and a half hours. Each failure is logged by the message's topic and id and the kind of error, never by whom it was for. Then the message becomes a dead letter (logged, and kept in `nest_outbox.dead_letters` for 30 days), and the later messages of its key go on without it.
- **Restarts.** What was committed but not handed off is handed off after a restart. On shutdown the relay stops claiming, lets the hand-offs it started finish, and releases the rest. Delivery is at least once: a hand-off that worked but wasn't noted as done goes again, with the same activity ids (the `Accept`, `Reject` and `Undo` ids are made from the message's), which other servers drop the second time.

Notifications and other listeners in the app's process still take the events (`@nestjs/event-emitter`), emitted after the commit.

## Personas and posting as the group

A persona is someone's profile in one group, with its own name, avatar and bio: a local actor of type `persona`, with its own keys and address (`/personas/{name}`), so what it writes goes to other servers in its name alone. Its `personas` row says whose it is, which group it writes in, and whether that group's members may know it's them (`owner_visible_to`); the group's moderators always may.

A post or comment has one author: a person, a persona or the group itself. The group is for its moderators and up, and for its other members too when the group turns on `members_write_as_group`: off by default, and only admins turn it on. Turned off, members neither write as the group nor change what they wrote as it. `PostAs` decides it from the request's `as`, in the transaction that writes. When the author isn't the person who wrote it, `posts.posted_by_actor_id` keeps who did. It never leaves the server: the API shows it as `writtenBy` only to who may know (`PersonaPolicy.seeOwner`, or a group's moderators for what the group wrote), and notifications for what is done to such a post go to that person. A persona has no wall, profile or friends, and needs its owner's active membership to write: a ban covers it, leaving hides it until they're back. Deleting one ends it for its owner (nobody writes as it again) and keeps what it wrote under its name, or, with `withPosts`, deletes all of that too, its name and avatar with it.

A group's `pinned_post_id` is one post written as the group: its wall leads its first page with it. Only moderators and up pin, whoever wrote the post.

## Groups across Pletyvo servers

Members of a group here may live on other Pletyvo servers, and people here may be members of groups there (the whole story: [Federation](./federation#groups-across-pletyvo-servers)).

- **On the group's server.** `GroupPeers` reads another server's NodeInfo to tell whether it takes group members (`groupMembers`) or answers for its people (`profiles`), with one cache for both. `GroupMembersService` invites people there (looked up by address) and records what its moderators decide about them in the outbox; `GroupMembershipFederation` sends it as `Invite`, `Accept`, `Reject` or `Remove`, signed by the group. What a member there would be notified of here, `NotificationListeners` records in the outbox too, and `GroupNotices` sends it to their server as the group's `Announce`. `GroupMembersApiController` (`/group-members-api/*`, requests signed by a person of another server with an address only, checked by `SignedRequests` with the body's digest) answers what their servers relay in their name, through `GroupMembersApiService`, which calls the same services with a `Viewer` whose `id` is null: rules go by `actorId`. `FederationDelivery` sends posts on a group's wall to the servers of its members too, those for members to them alone.
- **On a member's server.** `RemoteGroupMemberships` takes the group's activities and keeps the person's copy of their membership in `group_members` (whose group may be any group's actor; `MembershipCopies` makes every change to one and drops late news) and tells them; it forgets the group's posts for members once nobody here is one. `RemotePosts` keeps the group's posts on its wall. `RemoteGroupNotices` takes the group's `Announce`s and emits events that `NotificationListeners` turns into notifications. `RemoteGroupsService` relays what people here ask (`/groups/@slug@server`, its wall, likes, comments) through `BetweenServers`, keeps a card of the group (`remote_groups`) and copies its pictures; `GroupsController`, `GroupMembersController` and `PostsService` hand it the requests for groups of other servers. `RemoteGroupModeration` sends what they do as its moderators, admins and owners. `role` in the copy stays `member`, since rules here go by it; the role there is in `origin_role`. `RemoteGroupWriting` sends what they write, `RemoteGroupPersonas` their group profiles, and `RemoteGroupStickers` reads the group's sticker packs. What a member on another server wrote here goes to the other members' servers from the group (`FederationDelivery`), and `RemotePosts` there takes it.

Groups and people of other servers share the relay's parts, in `src/federation`:

- `between-servers.ts`: `BetweenServers` makes the signed requests of the APIs between servers in a person's name (`call()`), turns their errors into this server's, and reads the people their answers name (`actorAt()`).
- `relay-budget.ts`: `Budget`, the time one request here may spend fetching from other servers, so a slow server holds no request for long; `inTurns()`, a few fetches at a time.
- `remote-pictures.ts`: `RemotePictures` copies a picture of another server here, with the care federation takes (https, a public address, no redirect, within the upload limit and the budget).
- `remote-wall-posts.ts`: `RemoteWallPosts` keeps the posts of a wall there by uri, as their server shows them, with their pictures.

## Photos and videos of posts

A post with photos or videos is published in two steps, so that no request carries or converts a large file:

1. **Upload.** `UploadsService` (`src/media`) signs a link for one file of a stated type and size, to `to_process/{actor}/{random name}`. The browser `PUT`s the file there: to S3 directly, or to the app (`/uploads/file`) when files are kept on a local disk.
2. **Post.** `POST /walls/:wall/pending-posts` takes the post's fields and the paths of its uploads. `PendingPostsService` checks that the person may write there and that the files are theirs, stores a `pending_posts` row and queues it: on `pending-posts-videos` when it has a video, on `pending-posts-photos` otherwise, so photos don't wait behind videos.
3. **Processing.** The worker downloads each file, checks what it really is, and makes WebP of a photo (`image-processing.ts`) or MP4 and a poster of a video (`VideoProcessor`, with `ffmpeg`). It then publishes through `PostsService`, which checks the rights again, and deletes the row and the originals. For a group on another server it first marks the row as sent (`sent_at`): from then on the author can't take the post back.
4. **Failure.** What can't get better (a broken file, a wall closed meanwhile) deletes the pending post at once and leaves its author a `post_failed` notification with its text. Anything else, a full disk included, is tried again, six times in all.

A pending post is never in `posts`, so no feed, search or federation can show it; its author lists theirs at `/pending-posts`. A job every five minutes queues again those whose job was lost. A published one leaves its draft id in `published_drafts` for a week, so the same draft sent again after a lost answer isn't posted twice. With files on a local disk and `LOCAL_UPLOADS_CLEANUP=true`, `UploadsCleanup` deletes uploads no post took within a day. Comments, albums, avatars, covers and stickers still upload through `/media`.

## People across Pletyvo servers

People here can open the pages of people on other Pletyvo servers, and the other way round (the whole story: [Federation](./federation#profiles-across-pletyvo-servers)). It works like groups: the person's server answers, the viewer's server relays.

- **On the person's server.** `PeopleApiModule` (`src/profiles/people-api.*`): `PeopleApiController` (`/people-api/*`, signed requests as for the group API) answers through `PeopleApiService`, which calls `ProfilesService`, `PostsService` and `AlbumsService` with a `Viewer` whose `id` is null. NodeInfo says `metadata.pletyvo.profiles: 1`. The group API's `posts/state` and `posts/comments` answer for posts on a person's wall too.
- **On the viewer's server.** `RemotePeopleModule` (`src/profiles/remote-people.*`): `RemotePeopleService` relays a person's page, wall, albums and photos (`/profiles/@name@server`), keeps the posts it is shown on their wall and their albums (`photo_albums`, `album_photos`, by their ids there), and copies their cover. `ProfilesController` lives in this module, not in `ProfilesModule`, since it answers for people here and elsewhere: `RemotePeopleService` needs `FederationModule`, which imports `ProfilesModule`. `PostsService` hands it the walls of people elsewhere, `AlbumsController` and `AlbumsService` their albums and photos; `RemoteGroupsService` reads the likes and comments of their posts there (`states()`, `comments()`).
- **Profile changes.** `ProfilesService` and `GroupsService` record `actor.updated` in the outbox with a change other servers show (name, bio, avatar, cover, a profile's visibility, a group hidden from search). `ActorFederation` sends it as `Update(Person)` or `Update(Group)`. `RemoteActorUpdates` takes the ones that arrive.
- **Avatars.** Each time a remote actor is stored (`actor.remote_stored`), `RemoteActorPicturesJobs` compares its picture addresses with those of the copies here (`*_source`). When one changed, it queues a job on the `remote-actor-pictures` BullMQ queue, one per actor at a time. `RemoteActorPicturesProcessor` then copies the avatar of a person, or a group card's avatar and cover. It also reads an actor's document again when asked (a person's page does, once a day at most). `UnusablePictures` remembers for a day, in Redis, a picture that couldn't be had. At start, `RemoteActorPicturesBackfill` queues a read of the documents of the people someone here follows or is followed by, when theirs was never read. The processor and the backfill run only where the [background work](#background-work) runs; elsewhere the jobs wait in Redis.
- **Pictures of posts.** `RemotePosts` queues the pictures of a post or comment another Pletyvo server sent on a queue of their own, `remote-post-pictures` (`RemotePostPicturesJobs`), with what the same write stored. `RemotePostPicturesProcessor` has `RemoteWallPosts.copyPictures()` attach them and, once all are here, take the link to the original out of the text. A post edited since is left to the edit's own job.
- **New friends.** When someone here becomes friends with a person on another server, a message in the outbox, recorded with the friendship, has `FriendWallsJobs` queue a read of that person's wall on the `friend-walls` queue, in the name of the person here. `FriendWallsProcessor` keeps its newest posts (`RemotePeopleService.bringWall()`), and tries again for about an hour while that server is silent or some of it (a picture, a shared post) may still come. A second read, ten minutes later, gets what the first came too early for.
- **Shares.** `RemotePosts.quotedPost()` finds the post a share quotes, or reads it from the sharer's own server when that is a Pletyvo one. A post read this way is read once more after it is stored, by a message in the outbox recorded with it, so an edit or a deletion made meanwhile is not missed. A share kept with a link, because that failed, becomes a share on a later view of its wall. `FederationDelivery` sends a post's edits and deletion to the followers of those who shared it too.

## Encrypted messages

Private messages are encrypted on people's devices ([what that protects, and what it doesn't](./encrypted-messages)). The backend never runs the encryption. It stores and passes on what devices produce, and checks shapes and sizes only (Zod, with the exact sizes in `src/e2ee/e2ee-sizes.ts`): the devices verify everything else, because the server is the party they don't trust.

| Layer | Where | What it knows |
| --- | --- | --- |
| `@pletyvo/e2ee` | `packages/e2ee` | The encryption, as plain functions over bytes: keys and key records, the recovery key, trust marks, chat keys, messages, files. The same code runs in a browser and in Node. The backend has it as a dev dependency, for its tests alone (`test/support/e2ee-device.ts` is the reference client), so the production image holds none of it. A test compares the backend's sizes with the package's constants. |
| `E2eeModule` | `src/e2ee` | Key records, every version of them, and trust marks. Nothing of conversations or of other servers. |
| `ConversationsModule` | `src/conversations` | Conversations, chat key envelopes, message rows, files and blocks, with every rule about who may write to whom (`conversation-rules.ts`). It has no routes and doesn't know how another server is reached: what one must be told is a message in the outbox (`message.sent`, `message.deleted`, `conversation.accepted`, one at a time per conversation). |
| The federation pieces | `src/federation` | `MessageFederation` builds and sends the `Create`, `Accept` and `Delete`. `RemoteMessages` takes the ones that arrive. `E2eeFederationController` answers the four signed `GET`s (key records, chat keys, the outbox of sent messages, files), and `RemoteE2ee` asks them of another server. |
| `MessagesModule` | `src/messages` | The client API. It is the only place that asks another server for something in a person's name: a key record, a chat key that is missing, a file, and what a delivery lost (`CatchUp`). |

The layers follow `follows`, `federation` and `friends`: rules below, federation in the middle, the client API on top.

What happens in a conversation is emitted as events after the commit, one per local person. `MessageListeners` in `src/notifications` turns them into events on the stream the web app already holds (`message`, `message_deleted`, `chat_key`, `chat_request`, `chat_accepted`, `messages_read`) and into a push that says who wrote and never what.

Encrypted files are stored by `OpaqueFiles` (`src/media`) under `e2ee/`, at a random name with no type, and are never processed. How the two servers talk is in [How two servers talk](./federation#private-messages), the addresses in [`docs/urls.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md), and the tables in [Database schema](./database#encrypted-messages).

### Group chats

`GroupChatsModule` holds encrypted group chats, from the rules to the routes. It uses `E2eeModule` for key records, `FederationModule` to reach other servers and `MessagesModule` to find people.

- **Who is in a group.** `GroupRoster` makes every change of a group's list of people under a lock of its row, and each change raises the list's number (`group_chats.roster`). A message, a reaction and a new name are taken only under a chat key made for the current number, otherwise the answer is `409 GROUP_CHAT_STALE`: the app then makes a new key and sends again.
- **Signatures.** Devices sign invitations, departures, keys, names and messages. The backend stores them and checks shapes, sizes, rights and the number, never a signature.
- **On the group's server.** `GroupChatsController` and `GroupMessagesController` answer people here, `GroupChatsApiController` answers other servers in the name of theirs. Both call the same services, with a `Viewer` whose `id` is null for someone from elsewhere. `GroupChatNotices` tells other servers what happened.
- **On the server of a person in a group elsewhere.** `GroupChatsElsewhere` relays what they do and answers their list from `remote_group_chats`, which `RemoteGroupChats` and `RemoteGroupChatNotices` (`src/federation`) keep. `GroupFilesElsewhere` passes files on, and `GroupDepartures` says that someone left, or has new keys, trying again for about two hours.
- **Cleanup.** A job deletes expired messages every minute, with their files and the old chat keys nothing needs any more.

What goes between the servers is in [How two servers talk](./federation#group-chats).

## Push notifications

With VAPID keys set, people get notifications and new messages while their app is closed. `PushSubscriptionsService` (`src/notifications`) keeps one subscription for each sign-in, and queues a push for each device. `PushProcessor` sends them where the [background work](#background-work) runs. `WebPushService` encrypts a push for its one device and signs it with the server's key. A subscription ends with its sign-in, or when the push service answers that the device is gone.

Where a push goes depends on the device. A browser has the push service of its maker (Google, Mozilla, Apple or Microsoft), the Android app has Google's, and these take pushes from any server. Apple takes an app's pushes only from the app's publisher. So the iPhone app's go through the **push relay** (`apps/push-relay`), a small Node service without a database that the publisher runs at `push.pletyvo.social`. A server doesn't need one of its own.

```mermaid
sequenceDiagram
  participant App as iPhone app
  participant Relay as Push relay
  participant Server as Pletyvo server
  participant Apple
  App->>Relay: Apple's token for this phone, the server's public push key
  Relay->>App: an address with both sealed in it
  App->>Server: the address, and the keys to encrypt with
  Note over Server: later: a notification
  Server->>Relay: POST to the address, encrypted and signed
  Relay->>Apple: the same bytes, with the publisher's key
  Apple->>App: the app decrypts and shows them
```

- **Nothing is stored in the relay.** What it needs to know of a phone is in the address, sealed with the relay's own key.
- **One server per address.** The relay takes a push only when the server the address was made for signed it, and at most 60 a minute for one phone.
- **Its answers** mean what other push services' do: `410` ends the subscription, and after `503` the server tries again.
- **`PUSH_RELAY_URL`** says whose addresses the server takes, besides those of the browsers' push services.

How to run one is in [its README](https://github.com/pletyvo-social/pletyvo/blob/main/apps/push-relay/README.md). What everyone on the way can see is in [Encrypted messages](./encrypted-messages#notifications).

## What the apps share

What the web app does beside showing its pages is in packages, so that a phone app can use the same code. An app takes them as TypeScript source and builds them itself. Why it was done this way is in [a decision record](https://github.com/pletyvo-social/pletyvo/blob/main/docs/adr/0001-shared-data-layer.md).

| Package | What it holds |
| --- | --- |
| `@pletyvo/types` | What the client API sends and takes (`docs/openapi.yaml`), as the apps read it. Types only. |
| `@pletyvo/i18n` | The words of the interface in English and Ukrainian, and the settings of i18next each app starts with. |
| `@pletyvo/api-client` | Requests (an `ApiError` carries the backend's `errorCode`), the session and its renewal, uploads, the live stream. |
| `@pletyvo/core` | The server's data as React hooks, the app's own state, encrypted messages on the device, limits and wording. |
| `@pletyvo/e2ee` | The encryption itself ([above](#encrypted-messages)). |

**The device.** The packages use nothing that only a browser page has: their linter refuses `window`, `document`, `localStorage` and the like. Each app hands in what its device does, once, as it starts. `setPlatform()` in `@pletyvo/api-client/platform` takes the server's address, where settings are kept, uploads with their progress, taking turns between tabs, and whether the app is in view. `setMessagePlatform()` in `@pletyvo/core/messages/platform` takes where the keys of encrypted messages are kept, and how their files are encrypted, previewed and converted. The browser's are handed in by `apps/frontend/src/platform.ts`; tests have devices of their own (`src/test` in both packages).

**The server's data** is read with [TanStack Query](https://tanstack.com/query): one thing with `useResource`, a list with `usePaged` or `usePosts`. Its rules are in `packages/core/src/query`:

- Each sign-in has a query client of its own, and every key starts with the server's address. What was read for one account never shows for another.
- Nothing is read again by itself: not when the app comes back into view, not back online, not after a failure. A screen reads what it shows as it opens. After that, what the person does and the events of the live stream change the copy.
- A list is one query, with pages of our own. Refreshing the feed or a wall reads the first page and keeps the older posts. When so many are new that some may be missing between the two, the list starts over from that page. TanStack's `useInfiniteQuery` would read every page again, and would lose a change made while a page loads.
- A write is a plain call to the API, which then changes the loaded copy.
- Decrypted text is never in a query. A conversation keeps it in its own state, in memory only.

**The app's own state** (open conversations, drafts, whether messages are on) is in [Zustand](https://zustand.docs.pmnd.rs) stores. Signing out empties them.

## Where new features go

Later stages add modules in the same shape: likes and comments beside `PostsModule`, friends on top of `FollowsModule`. When you add one:

- give it its own folder and module, and import it in `AppModule`;
- add a migration for its tables, which must pass `migration:run` and `migration:revert`;
- if other servers need to know, record an outbox message in the change's transaction (`src/federation/federation-outbox.ts`), rather than importing `FederationModule`, and emit an event for what reacts in the app's process (notifications);
- add an `ActivityEvent` name for each new action, and i18n keys in both languages.
