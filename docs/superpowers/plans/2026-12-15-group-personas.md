# Group personas, posting as the group, pinning: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A member can write in a group as a persona of their own (name, avatar or colour, bio, and whether members see who plays it), moderators can write as the group itself, and a post made as the group can be pinned to the top of the group's wall.

**Architecture:** A persona is a new local actor type (`persona`) with its own keys and ActivityPub address (`/personas/{name}`), owned by one account and bound to one group (`personas` table). Posts and comments made as a persona or as the group have that actor as `author_actor_id`; the person who wrote them is kept in the new `posts.posted_by_actor_id`, shown only to whoever may know (`writtenBy`). Pinning is `groups.pinned_post_id`; the wall's first page leads with it.

**Tech Stack:** NestJS + TypeORM (PostgreSQL), Zod, Fedify, Vitest; React + Vite, i18next.

**Spec:** this plan's "Decisions" section, from the design canvas https://claude.ai/artifact/8nnuescDsMdTb3gM2QFBHb (boards `Personas.dc.html`, `GroupPosting.dc.html`, `m/MPersona.dc.html`, `m/MPostAs.dc.html`) and the user's go-ahead for personas, posting as the group and pinning.

## Decisions

From the design (the user's):
- A persona lives in one group only: name (1–50 code points), bio (0–500), avatar picture or a colour. Up to 3 live personas per person per group.
- "Who can see it's you": `members` (byline "played by X", linked) or `moderators` (members see the persona only). Group moderators and up always see who is behind a persona. The owner sees it too.
- "Post as" in the post box: me, each of my personas in this group, the group (moderators and up only). The choice is remembered per group. The comment box has an avatar button that switches between the same identities.
- Persona marks: round avatar with a dashed ring, a "group profile" chip. Group marks: square avatar, a "posted as the group" chip. On a post made as the group, moderators see "Author: X · only moderators see this"; members see the group alone. Any moderator edits or deletes a post made as the group.
- A post made as the group can be pinned to the top of the group page (checkbox in the composer, and pin/unpin on the post).
- Group setting "Allow group profiles" (admins and owners), on by default. Off: no new personas; existing ones stay usable.
- Deleting a persona keeps its posts and comments, signed "Deleted profile" with no avatar. Can't be undone.
- Bans cover the person and all their personas (posting as any identity needs the person's own active membership). Leaving hides the personas (no posting, no managing) until they rejoin.
- A persona's posts don't go on the owner's wall; outside the group they look the same: "Torvald ▸ Saturday Dungeons".

Calls made here (not in the design; the user may override):
- Likes stay the person's own; there is no "like as".
- The persona colour is one of the 4 existing accents (`sand`, `oak`, `grey_wood`, `beige`), stored in the persona actor's `profile_appearance.accent`, not 5 new hex values.
- Only one pinned post per group; pinning another replaces it.
- "Played by" never leaves the server: other servers see the persona alone, whatever its setting. `members` means active members here (and the owner and moderators), not anonymous readers of a public group.
- Persona names in addresses are generated (`p_` + 12 random `[a-z0-9]`), never derived from the owner, and share the one actor namespace (WebFinger works for them).
- The persona page is a card (`/persona/:name` in the app): name, avatar, bio, group, since when, who plays it when the viewer may know. No post list of its own.
- The "post as" choice is remembered per group and device in `localStorage`.
- The comment-as button shows on the group page only (where the identities are loaded); elsewhere comments are the person's own.
- Notifications meant for a persona go to its owner; for a post made as the group, to the moderator who wrote it. Nobody is told of what they did themselves, through any identity.

## Global Constraints

- Every UI string, error and notification text in both English and Ukrainian (`apps/frontend/src/i18n/locales/{en,uk}.json`, backend `src/i18n/{en,uk}/`).
- Backend rules in `apps/backend/AGENTS.md` apply in full: Zod for all input, `@ApiRoute()` on every route, response schemas in `*.views.ts` with `.meta({ id })`, `AppException` with i18n keys, `ActivityLog.record()` with ids only, hand-written SQL migrations with explicit constraint names that pass `migration:run` and `migration:revert`, entities matching them (`pnpm build && pnpm typeorm migration:generate src/database/migrations/x --dr` reports no changes), `newId()` UUIDv7, `timestamptz`, `pnpm openapi` after route changes.
- Before backend work, load the matching `nestjs:nestjs-*` skills (data, feature, auth, testing).
- No trackers, telemetry, CDNs or Google Fonts. No secrets.
- Nothing about who is behind a persona or a group post ever goes to another server, into a log line other than ids, or into an API answer for someone who may not know it.
- Commit after each task; messages in the repo's style (`feat(backend): …`, `feat(frontend): …`), ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Leaking the person behind a persona.** Every answer that carries a persona-authored post or comment (wall, feed, post page, comments, search, notifications, shares of it, the persona page, federation documents) must leave `writtenBy` null for a member when the persona shows its owner to moderators only, and for anyone not an active member. Test in Task 3 (`writtenBy` matrix) and Task 7 (actor document and Note carry no owner).
2. **A persona used after its owner lost the right.** Posting or commenting as a persona after the owner left, was banned, or deleted the persona must fail (403 / 404), and as the group after a moderator was demoted. Test in Task 3.
3. **Persona names colliding with people's and groups'.** A persona's generated name sits in the one namespace: walls, profiles, friends, albums, invitations and search must not treat a persona as a person or group. Test in Task 2 (`/walls/{persona}` 404, friend request 404, invite 404, search finds no persona).
4. **The pinned post and the wall's pages.** The pinned post shows once, first, on the first page only; a deleted, unpinned or replaced pin goes away; a members-only pin isn't shown to non-members. Test in Task 4.
5. **Self-notifications through another identity.** A person commenting as their persona on their own post, or the moderator who wrote a group post commenting on it as themselves, gets no notification. Test in Task 5.

---

## File structure

Backend, new:
- `src/personas/persona.entity.ts`: `Persona` row.
- `src/personas/persona-options.ts`: `PERSONA_OWNER_VISIBILITIES`, limits.
- `src/personas/persona.schemas.ts`, `persona.views.ts`, `persona.policy.ts`, `personas.service.ts`, `personas.controller.ts`, `personas.module.ts`.
- `src/personas/post-as.ts`: resolves who a post is written as (`resolvePostAs()`).
- `src/database/migrations/1797500000000-group-personas.ts`.
- `test/personas.e2e-spec.ts`, `test/group-posting.e2e-spec.ts`.

Backend, changed: `actors/actor-type.ts`, `actors/actor.entity.ts`, `instance/instance-urls.ts`, `groups/group.entity.ts`, `groups/group.schemas.ts`, `groups/group.views.ts`, `groups/groups.service.ts`, `posts/post.entity.ts`, `posts/post.schemas.ts`, `posts/post.views.ts`, `posts/post.policy.ts`, `posts/posts.service.ts`, `posts/posts.controller.ts`, `posts/walls.service.ts`, `profiles/profile.views.ts`, `profiles/profiles.service.ts`, `notifications/notification.listeners.ts` (and/or `notifications.service.ts`), `federation/*` (actors, delivery, inbox, pages), `common/activity-log.ts`, `app.module.ts`, i18n catalogs, `docs/openapi.yaml`, `docs/urls.md`.

Frontend, new:
- `src/lib/personas.ts` (+ `personas.test.ts`): API calls and the remembered "post as" choice.
- `src/components/PostAsPicker.tsx` (+ `.module.css`): the radiogroup above the composer.
- `src/components/IdentityProvider.tsx`: React context with the group's identities, for the comment-as button.
- `src/pages/PersonasPage.tsx` (+ css): manage my personas in a group (create, edit, delete).
- `src/pages/PersonaPage.tsx` (+ css): a persona's card.

Frontend, changed: `src/lib/views.ts`, `src/lib/posts.ts`, `src/lib/comments.ts`, `src/lib/groups.ts`, `src/components/Avatar.tsx` (+css: dashed ring), `src/components/PostCard.tsx`, `src/components/Comments.tsx`, `src/components/Composer.tsx`, `src/components/ActorLink.tsx`, `src/pages/GroupPage.tsx`, `src/pages/GroupSettingsPage.tsx`, `src/App.tsx`, locales.

---

### Task 1: Schema: personas, persona actors, pins, real authors

**Files:**
- Create: `apps/backend/src/database/migrations/1797500000000-group-personas.ts`, `apps/backend/src/personas/persona.entity.ts`, `apps/backend/src/personas/persona-options.ts`
- Modify: `apps/backend/src/actors/actor-type.ts`, `apps/backend/src/actors/actor.entity.ts`, `apps/backend/src/instance/instance-urls.ts` (`ACTOR_SEGMENTS`), `apps/backend/src/groups/group.entity.ts`, `apps/backend/src/posts/post.entity.ts`, `apps/backend/docs/urls.md`
- Test: `apps/backend/src/instance/instance-urls.spec.ts`, `apps/backend/src/federation/actor-identifier.spec.ts`

**Interfaces:**
- Produces:
  - `ACTOR_TYPES = ['person', 'group', 'persona']`; `ACTOR_SEGMENTS.persona = 'personas'`; `urls.actor('persona', name)` = `{base}/personas/{name}`.
  - `PERSONA_OWNER_VISIBILITIES = ['members', 'moderators'] as const`, `type PersonaOwnerVisibility`; `MAX_PERSONAS_PER_GROUP = 3`, `MAX_PERSONA_NAME_LENGTH = 50`, `MAX_PERSONA_BIO_LENGTH = 500`.
  - Entity `Persona` (table `personas`): `actorId` (PK, FK actors CASCADE, `personas_pkey`, `personas_actor_id_fkey`), `ownerActorId` (FK actors CASCADE, `personas_owner_actor_id_fkey`), `groupActorId` (FK `groups.actor_id` CASCADE, `personas_group_actor_id_fkey`), `ownerVisibleTo: PersonaOwnerVisibility` (CHECK `personas_owner_visible_to_check`), `createdAt timestamptz`, `deletedAt timestamptz | null`; index `personas_group_actor_id_owner_actor_id_idx (group_actor_id, owner_actor_id)`.
  - `Group.personasAllowed: boolean` (`personas_allowed`, default true); `Group.pinnedPostId: string | null` (`pinned_post_id`, FK posts ON DELETE SET NULL, `groups_pinned_post_id_fkey`).
  - `Post.postedByActorId: string | null` (`posted_by_actor_id`, FK actors ON DELETE SET NULL, `posts_posted_by_actor_id_fkey`; CHECK `posts_posted_by_check`: `posted_by_actor_id IS NULL OR posted_by_actor_id <> author_actor_id`; index `posts_posted_by_actor_id_idx`).
  - `actors_type_check` widened to `('person', 'group', 'persona')`.

- [ ] **Step 1: Write failing unit tests**: `instance-urls.spec.ts`: `urls.actor('persona', 'p_abc123def456')` equals `https://example.org/personas/p_abc123def456`; `actor-identifier.spec.ts`: `parseActorIdentifier('personas/p_abc123def456')` → `{ type: 'persona', name: 'p_abc123def456' }`.
- [ ] **Step 2: Run** `pnpm --filter backend exec vitest run src/instance/instance-urls.spec.ts src/federation/actor-identifier.spec.ts`: FAIL.
- [ ] **Step 3: Implement** the type, segment, entities and the migration (`GroupPersonas1797500000000`; `down` drops in reverse and restores the old type CHECK after deleting persona actors). Doc comments in the codebase's voice. Add the persona rows to the tables in `docs/urls.md` (address, handle, inbox; browser redirect to `{FRONTEND_ORIGIN}/persona/{name}`).
- [ ] **Step 4: Run** the unit tests: PASS. `pnpm --filter backend typecheck`: clean (fix every `Record<ActorType, …>` and exhaustive switch the new type breaks).
- [ ] **Step 5: Verify the schema**: `pnpm --filter backend db:up`, then `pnpm --filter backend test:e2e -- test/http.e2e-spec.ts` (migrates and reverts the template). `pnpm --filter backend build && cd apps/backend && pnpm typeorm migration:generate src/database/migrations/x --dr`: "No changes in database schema were found".
- [ ] **Step 6: Commit** `feat(backend): personas table, persona actors, pinned posts and real authors in the schema`.

### Task 2: Personas API and the group setting

**Files:**
- Create: `apps/backend/src/personas/{persona.schemas,persona.views,persona.policy,personas.service,personas.controller,personas.module}.ts`
- Modify: `apps/backend/src/app.module.ts`, `apps/backend/src/groups/{group.schemas,group.views,groups.service}.ts`, `apps/backend/src/profiles/{profile.views,profiles.service}.ts`, `apps/backend/src/common/activity-log.ts`, i18n catalogs, and every actor-type branch that would take a persona for a person (at least `posts/walls.service.ts` `of()`, `friends/friends.service.ts`, `profiles/profiles.service.ts`, `albums/albums.service.ts`, `groups/group-members.service.ts` `person()`, `search/search.service.ts`, `notifications/notification.listeners.ts` `postCreated`)
- Test: `apps/backend/test/personas.e2e-spec.ts`, `apps/backend/src/personas/persona.policy.spec.ts`

**Interfaces:**
- Consumes: Task 1 entities and constants.
- Produces:
  - Routes (all under `/api/v1`):
    - `GET /groups/:slug/personas/mine` → `PersonaList { items: PersonaView[] }`: the viewer's live personas there, oldest first; 403 `NOT_A_MEMBER` unless the viewer is an active member.
    - `POST /groups/:slug/personas` body `createPersonaSchema` → 201 `PersonaView`; 403 `NOT_A_MEMBER`, 403 `PERSONAS_OFF`, 409 `PERSONA_LIMIT`.
    - `PATCH /personas/:name` body `updatePersonaSchema` → `PersonaView`; owner only, while an active member (else 404 `PERSONA_NOT_FOUND`).
    - `DELETE /personas/:name` → 204; owner only, while an active member.
    - `GET /personas/:name` (access `optional`) → `PersonaView`; deleted ones answer with `deleted: true` and nothing else of theirs.
  - `createPersonaSchema = strictObject({ name: plainText(50), bio: optionalPlainText(500, { multiline: true }), avatarMediaId: z.uuid().nullable().default(null), accent: z.enum(ACCENTS).default('sand'), ownerVisibleTo: z.enum(PERSONA_OWNER_VISIBILITIES).default('moderators') })`; `updatePersonaSchema` the same fields, all optional (`updateObject`).
  - `PersonaView` (`.meta({ id: 'Persona' })`): `{ actor: ActorSummary, bio: string | null, accent, group: { slug, name, handle }, createdAt, deleted: boolean, writtenBy: WrittenBy | null, ownerVisibleTo: PersonaOwnerVisibility | null (the owner only), permissions: { edit: boolean } }`.
  - `WrittenBy` (in `profile.views.ts`, `.meta({ id: 'WrittenBy' })`): `{ actor: ActorSummary, visibleTo: 'members' | 'moderators' }`.
  - `ActorSummary` gains `persona: { accent: Accent, deleted: boolean } | null` (set for type `persona`), filled in `ProfilesService.summaries()`.
  - `PersonaPolicy` (`@Policy()`): `seeOwner(viewer: User | null, persona: Persona, role: GroupRole | null): boolean`: owner, moderators and up, or any active member when `ownerVisibleTo = 'members'`. `manage(user: User, persona: Persona, role: GroupRole | null): boolean`: owner and active member.
  - `PersonasService.create(user, slug, input)`, `update(user, name, input)`, `remove(user, name)`, `view(name, viewer)`, `mine(user, slug)`; `PersonasService.find(actorId): Promise<Persona | null>`; exported for Task 3.
  - Group: `updateGroupSchema.personasAllowed?: boolean`; `GroupView.personasAllowed: boolean`.
  - `ActivityEvent` gains `persona.created`, `persona.updated`, `persona.deleted` (ids: `userId`, `actorId` the user's, `groupId`, `targetActorId` the persona's).
  - Errors (i18n `errors.personas.*`): `PERSONA_NOT_FOUND`, `PERSONAS_OFF`, `PERSONA_LIMIT`.

Rules the service keeps: the persona actor is created with `actors.createLocal({ type: 'persona', name: p_<12 random [a-z0-9]>, displayName, summary })` with keys made before the transaction, retried with a new name on `NAME_TAKEN` (3 tries); a `profile_appearance` row with `accent` and `avatarMediaId` (claimed by the user as `avatar`); the limit counts live personas of the owner in the group under `lockGroup()`; delete sets `deleted_at`, clears the actor's `display_name` and `summary` and the appearance's avatar, in one transaction.

- [ ] **Step 1: Write failing policy unit tests** (`persona.policy.spec.ts`): `seeOwner` true for the owner with any role or none; true for a moderator when `moderators`; false for a member when `moderators`; true for a member when `members`; false for null role when `members`; `manage` false for the owner with role null.
- [ ] **Step 2: Write failing e2e tests** (`test/personas.e2e-spec.ts`, with `createTestApp()`, `registerUser()`, and a group made through `POST /groups`):
  - `a member creates a persona and sees it in mine`: 201, `actor.type === 'persona'`, `actor.displayName === 'Торвальд'`, `actor.persona.accent === 'oak'`, `mine.items.length === 1`.
  - `a fourth persona is refused`: 409 `PERSONA_LIMIT`; after deleting one, the next is 201.
  - `no personas when the group turned them off`: admin `PATCH /groups/:slug { personasAllowed: false }` → `personasAllowed: false`; create → 403 `PERSONAS_OFF`; an existing persona still answers `GET /personas/:name`.
  - `a non-member can't create or list`: 403 `NOT_A_MEMBER` for both; after leaving, `PATCH /personas/:name` → 404.
  - `the persona page shows who plays it only to whom it may`: owner `moderators` → member sees `writtenBy: null`, moderator sees `writtenBy.actor.id === owner`, `visibleTo: 'moderators'`; owner switches to `members` → member sees it, signed-out viewer sees null; `ownerVisibleTo` is present for the owner only.
  - `a deleted persona keeps no name`: after DELETE, `GET /personas/:name` → `deleted: true`, `actor.displayName === null`, `actor.avatar === null`, `actor.persona.deleted === true`.
  - `a persona is no person`: `GET /walls/{personaName}/posts` → 404; `POST /friends/requests` to the persona (body as the friends e2e tests send it) → 404; `POST /groups/{slug}/invitations { handle: personaName }` → 404; `GET /profiles/{personaName}` → 404; `GET /search/people?q=` with the persona's display name finds no persona.
  - `validation`: empty name → 400 `VALIDATION_FAILED`; 51-character name → 400.
- [ ] **Step 3: Run** `pnpm --filter backend exec vitest run --config vitest.config.e2e.ts test/personas.e2e-spec.ts` and the policy spec: FAIL.
- [ ] **Step 4: Implement** the module, the group setting, the `ActorSummary.persona` field and the actor-type audit (`grep -rn "'person'\|'group'" src --include=*.ts`: every branch that reads "not a group, so a person" must leave personas out).
- [ ] **Step 5: Run** the e2e file, `pnpm --filter backend test`, `pnpm --filter backend typecheck`: PASS.
- [ ] **Step 6: Commit** `feat(backend): personas in groups, and a group setting that allows them`.

### Task 3: Posting and commenting as a persona or as the group

**Files:**
- Create: `apps/backend/src/personas/post-as.ts`
- Modify: `apps/backend/src/posts/{post.schemas,post.views,post.policy,posts.service,posts.controller}.ts`, `apps/backend/src/posts/delete-post.ts` if needed, `apps/backend/src/posts/posts.module.ts`, `apps/backend/src/common/activity-log.ts` (`ActivityIds.asActorId`), i18n
- Test: `apps/backend/test/group-posting.e2e-spec.ts`, `apps/backend/src/posts/post.policy.spec.ts`

**Interfaces:**
- Consumes: `PersonasService.find()`, `PersonaPolicy.seeOwner()`, `WrittenBy`, Task 1 columns.
- Produces:
  - `createPostSchema.as: z.uuid().optional()` and `createCommentSchema.as` the same: "The actor to write as: one of the user's live personas in this group, or the group itself (moderators and up). Left out: the user." Only on a group's wall; elsewhere a given `as` is 403 `CANNOT_POST_AS`.
  - `resolvePostAs(user, wall: Wall, as: string | undefined): Promise<{ authorActorId: string; postedByActorId: string | null }>` in `post-as.ts` (an injectable `PostAs` class): the user → `{ user.actorId, null }`; the group → needs `atLeast(role, 'moderator')`; a persona → needs its owner to be the user, live, in this group. Anything else → 403 `CANNOT_POST_AS` (a persona not the user's, deleted, or of another group).
  - `PostView.writtenBy: WrittenBy | null` and `CommentView.writtenBy`: for a persona author, its owner when `PersonaPolicy.seeOwner()`; for the group as author, `posted_by` to moderators and up (`visibleTo: 'moderators'`); null otherwise.
  - `PostPolicy.edit(user, post, role)` (gains `role`): the author, or `posted_by` when it is the user, or moderators and up when the author is the group. `PostPolicy.delete`: also `posted_by` when it is the user. `PostRecord` gains `postedByActorId?: string | null`.
  - The writing person may delete their own persona comment even after leaving (as `ownComment` does today), through `posted_by`.
  - `ActivityIds.asActorId?: string`; `post.created`, `comment.created` record it when not the user.

- [ ] **Step 1: Write failing policy unit tests**: `edit` true for `posted_by` user; true for a moderator on a group-authored post (`authorActorId === wallActorId`, wall a group); false for a member on it; `delete` true for `posted_by` user.
- [ ] **Step 2: Write failing e2e tests** (`test/group-posting.e2e-spec.ts`):
  - `a member posts as their persona`: `POST /walls/{slug}/posts { content, as: personaId }` → 201, `author.id === personaId`, `author.type === 'persona'`; the post isn't on the owner's wall (`GET /walls/me/posts` empty).
  - `writtenBy matrix`: for a persona post with `moderators`: owner sees `writtenBy.actor.id === owner`; moderator sees it with `visibleTo: 'moderators'`; member sees null; signed-out sees null; with `members`: member sees it, `visibleTo: 'members'`, signed-out null. The same on the post's comments (`GET /posts/:id/comments`) and in the feed (`GET /feed`).
  - `a moderator posts as the group`: `as: groupActorId` → `author.id === groupActorId`; member sees `writtenBy: null`; another moderator sees `writtenBy.actor.id === writer`, can `PATCH` and `DELETE` it (`permissions.edit === true`); a member's `as: groupActorId` → 403 `CANNOT_POST_AS`.
  - `as is checked every time`: someone else's persona → 403; a deleted persona → 403; a persona of another group → 403; `as` on a person's wall → 403; after leaving the group → 403 `NOT_A_MEMBER`; after being banned → 403; a demoted moderator's `as: group` → 403.
  - `comments as a persona and as the group`: `POST /posts/:id/comments { content, as }` → 201 with that author; the writer edits it (`PATCH`) and deletes it.
  - `a persona's comment is deletable by the person after leaving`: leave, `DELETE /posts/{commentId}` → 204.
- [ ] **Step 3: Run** them: FAIL.
- [ ] **Step 4: Implement**: `PostAs`, the schema fields, `posted_by_actor_id` on insert, `writtenBy` in `views()` and `commentViews()` (batch: one query for the personas of the page's authors, roles already loaded), the policy changes, the `ownComment` rule through `posted_by`.
- [ ] **Step 5: Run** the e2e file, `test/posts.e2e-spec.ts`, `test/comments.e2e-spec.ts`, `pnpm --filter backend test`, `typecheck`: PASS.
- [ ] **Step 6: Commit** `feat(backend): post and comment as a persona or as the group`.

### Task 4: Pinning a post made as the group

**Files:**
- Modify: `apps/backend/src/posts/{post.schemas,post.views,posts.service,posts.controller}.ts`, `apps/backend/src/common/activity-log.ts`, i18n
- Test: `apps/backend/test/group-posting.e2e-spec.ts`

**Interfaces:**
- Consumes: Task 3 (`as`), `Group.pinnedPostId`.
- Produces:
  - `createPostSchema.pinned: z.boolean().default(false)`: only with `as` = the group (else 400 `NOT_PINNABLE`).
  - `PUT /posts/:id/pin` → `PostView`; `DELETE /posts/:id/pin` → `PostView` (unpinning what isn't pinned changes nothing). Moderators and up of the post's group; the post must be live, top-level, on that group's wall and written as the group: else 403 `NOT_PINNABLE` (404 when the viewer can't read it).
  - `PostView.pinned: boolean`; `PostView.permissions.pin: boolean` (moderators and up, on a post made as the group).
  - The group wall's first page (no `cursor`) leads with the pinned post when the viewer may read it; every page leaves it out of the rest, and `nextCursor` comes from the rest.
  - `ActivityEvent` gains `post.pinned`, `post.unpinned` (`userId`, `actorId`, `groupId`, `postId`).

- [ ] **Step 1: Write failing e2e tests** (in `group-posting.e2e-spec.ts`):
  - `a group post pinned when made leads the wall`: post A as the group with `pinned: true`, then B as a member → wall items `[A, B]`, `A.pinned === true`.
  - `pinning another replaces it`: `PUT /posts/{C}/pin` (C as the group) → wall `[C, B, A]`, A `pinned: false`.
  - `the pinned post shows once`: pinned A plus B, C, D, all by members; with `limit=2`, page 1 → `[A, D, C]` (the pin, then `limit` others), page 2 → `[B]`, and A is on no page but the first.
  - `unpin and delete end it`: `DELETE /posts/{C}/pin` → `pinned: false`, wall back to chronological; pin again, delete the post → wall has no pinned post.
  - `who may pin`: a member → 403 `NOT_PINNABLE`; a moderator pinning a member's post → 403; `pinned: true` without `as` → 400 `NOT_PINNABLE`.
  - `a members-only pin`: pinned post with `visibility: 'followers'` isn't on a non-member's first page.
- [ ] **Step 2: Run**: FAIL.
- [ ] **Step 3: Implement** in `PostsService` (`pin()`, `unpin()`, and the first-page lead in `wall()` for group walls; lock the group row as `lockGroup()` does when setting `pinned_post_id`).
- [ ] **Step 4: Run** the e2e file and `test/posts.e2e-spec.ts`: PASS.
- [ ] **Step 5: Commit** `feat(backend): pin a post made as the group to the top of its wall`.

### Task 5: Notifications for personas and group posts

**Files:**
- Modify: `apps/backend/src/notifications/notification.listeners.ts` (and `notifications.service.ts` if recipient resolution lives there)
- Test: `apps/backend/src/notifications/notification.listeners.db-spec.ts`

**Interfaces:**
- Consumes: `Persona`, `Post.postedByActorId`.
- Produces: `recipientOf(post: Post): Promise<string | null>`: a persona author → its owner (none when the persona is deleted); the group as author → `posted_by` (none if null); else the author. Used for `comment`, `like` and `reply` recipients. A notification is skipped when the doer is the recipient or a persona of the recipient, or the recipient wrote the post as the group and comments on it as themselves.

- [ ] **Step 1: Write failing db-spec tests**: `a comment on a persona's post tells its owner`, `a like of a persona's comment tells its owner`, `a comment on a group post tells the moderator who wrote it`, `commenting as one's own persona on one's own post tells nobody`, `the writer of a group post commenting on it tells nobody`, `a comment on a deleted persona's post tells nobody`.
- [ ] **Step 2: Run** `pnpm --filter backend exec vitest run --config vitest.config.e2e.ts src/notifications/notification.listeners.db-spec.ts`: FAIL.
- [ ] **Step 3: Implement** `recipientOf()` and the self-checks.
- [ ] **Step 4: Run**: PASS; `test/notifications.e2e-spec.ts` still passes.
- [ ] **Step 5: Commit** `feat(backend): notifications for personas reach their owner, and for group posts their writer`.

### Task 6: OpenAPI and backend docs

**Files:**
- Modify: `apps/backend/docs/openapi.yaml` (generated), `docs/guide/architecture.md` (personas section in "Where new features go" becomes a section of its own: actors, `posted_by`, `writtenBy`, pinning), `docs/self-hosting/` only if a setting is added (none is).
- Test: `apps/backend/test/openapi.e2e-spec.ts`

- [ ] **Step 1: Run** `pnpm --filter backend openapi`; then the openapi e2e test: PASS.
- [ ] **Step 2: Commit** `docs(backend): personas, posting as the group and pinning in the API and the guide`.

### Task 7: Federation of personas and group posts

**Files:**
- Modify: `apps/backend/src/federation/{federated-actors.service,federation.delivery,federated-posts.service,inbox.handlers,federation-pages.controller,federation.routes}.ts` as needed
- Test: `apps/backend/test/federation-posts.e2e-spec.ts` (or a new `test/federation-personas.e2e-spec.ts` with `test/support/remote-server.ts`), `apps/backend/src/federation/federation.delivery.spec.ts`

**Interfaces:**
- Consumes: Task 1 type and segment, Task 3 authors.
- Produces:
  - A live persona is a federated actor: `/personas/{name}` answers a `Person` (preferredUsername, name, summary, icon, keys, inbox, followers address, `manuallyApprovesFollowers: true`), WebFinger `acct:{name}@{domain}` finds it; nothing in it names the owner or links to them. A deleted persona is "hidden" (keys only, `withHidden`), so its Deletes still verify.
  - A persona's or the group's public post federates: from a persona, a Create from the persona (to its followers, none) and the group's Announce to the group's followers; from the group, a Create from the group to its followers and no Announce. Updates and Deletes go to the same followers, without repeats.
  - Persona authors pass `whereFederable` (they have no `profile_settings`; they are visible like their group).
  - A `Follow` of a persona from another server is answered with a `Reject`.
  - Browsers asking for `/personas/{name}` get a 302 to `{FRONTEND_ORIGIN}/persona/{name}`.

- [ ] **Step 1: Write failing tests**:
  - `a persona's actor document names no owner`: fetch `/personas/{name}` as `application/activity+json` → `type: 'Person'`, `name === displayName`, no field contains the owner's username or URI (stringify and check).
  - `WebFinger finds a persona`: `acct:{name}@{domain}` → `self` link is the persona URI.
  - `a persona's public group post reaches the group's remote followers`: the remote server follows the group; post as a persona → the remote inbox receives an `Announce` from the group whose object's `attributedTo` is the persona URI.
  - `a post as the group goes once`: post as the group → the remote inbox receives one `Create` from the group and no `Announce`.
  - `a Follow of a persona is rejected`.
  - `a deleted persona's post deletion still goes out`.
- [ ] **Step 2: Run**: FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** the federation e2e files and `pnpm --filter backend test`: PASS.
- [ ] **Step 5: Commit** `feat(backend): personas and group posts federate`.

### Task 8: Frontend API layer and the post marks

**Files:**
- Create: `apps/frontend/src/lib/personas.ts`, `apps/frontend/src/lib/personas.test.ts`
- Modify: `apps/frontend/src/lib/{views,posts,comments,groups}.ts`, `apps/frontend/src/components/{Avatar.tsx,Avatar.module.css,PostCard.tsx,PostCard.module.css,PostCard.test.ts,Comments.tsx,ActorLink.tsx}`, locales
- Test: `apps/frontend/src/lib/personas.test.ts`, `apps/frontend/src/components/PostCard.test.ts`

**Interfaces:**
- Consumes: the backend contract of Tasks 2–4.
- Produces:
  - Types in `views.ts`: `ActorSummary.type` adds `'persona'`; `ActorSummary.persona: { accent: Accent; deleted: boolean } | null`; `WrittenBy`; `Post.writtenBy`, `Post.pinned`, `Post.permissions.pin`; `Comment.writtenBy`; `GroupView.personasAllowed`; `Persona` (the `PersonaView`).
  - `lib/personas.ts`: `myPersonas(slug): Promise<Persona[]>`, `createPersona(slug, draft: PersonaDraft)`, `updatePersona(name, change: Partial<PersonaDraft>)`, `deletePersona(name)`, `getPersona(name)`; `type PersonaDraft = { name; bio; avatarMediaId; accent; ownerVisibleTo }`; `type Identity = { kind: 'me' | 'persona' | 'group'; actor: ActorSummary }`; `identitiesOf(me: ActorSummary, personas: Persona[], group: GroupView): Identity[]` (me, personas, then the group when `permissions.moderate`); `rememberedIdentity(slug, identities): Identity` and `rememberIdentity(slug, actorId)` over `localStorage['pletyvo.postAs.' + slug]`, falling back to me when the remembered one is gone.
  - `publishPost(wall, draft, { as?, pinned? })`, `postComment(postId, content, as?)`, `pinPost(id)`, `unpinPost(id)`.
  - `Avatar` prop `dashed?: boolean` (the persona ring); `actorPath()` for a persona → `/persona/{username}`.
  - PostCard: persona author → dashed ring, accent colour for the letter, chip `post.chip.persona`; group author → square, chip `post.chip.group`; deleted persona → `post.deletedPersona`, no avatar picture, no link; `writtenBy` with `visibleTo: 'members'` → byline `post.playedBy` with the linked name; with `moderators` → a line with the lock icon: `post.writtenByModsOnly` ("Author: X · only moderators see this" for a group author, "played by X · only moderators see this" for a persona); `pinned` → a "Pinned" label and a framed card; menu items "Pin to the top of the group" / "Unpin" when `permissions.pin`. Comments show the same marks at their size.

- [ ] **Step 1: Write failing tests**: `personas.test.ts`: `identitiesOf` order and the moderator-only group entry; `rememberedIdentity` returns the remembered persona, and falls back to me when it was deleted. `PostCard.test.ts` (the file's existing style): `a persona post shows the chip and no owner for a member`, `a members-visible persona post shows played by`, `a group post shows the moderators-only author line to a moderator`, `a pinned post shows Pinned`, `a deleted persona shows Deleted profile`.
- [ ] **Step 2: Run** `pnpm --filter frontend test`: FAIL.
- [ ] **Step 3: Implement**; every new string in `en.json` and `uk.json`.
- [ ] **Step 4: Run** `pnpm --filter frontend test`, `pnpm --filter frontend build`, `pnpm --filter frontend lint`: PASS.
- [ ] **Step 5: Commit** `feat(frontend): personas and group posts are marked, with who wrote them where the viewer may know`.

### Task 9: "Post as" in the group's post and comment boxes

**Files:**
- Create: `apps/frontend/src/components/PostAsPicker.tsx` (+ `.module.css`), `apps/frontend/src/components/IdentityProvider.tsx`
- Modify: `apps/frontend/src/components/{Composer,Comments}.tsx`, `apps/frontend/src/pages/GroupPage.tsx`, locales
- Test: `apps/frontend/src/pages/GroupPage.test.ts` (or a `PostAsPicker.test.ts`)

**Interfaces:**
- Consumes: Task 8 (`identitiesOf`, `rememberedIdentity`, `rememberIdentity`, `publishPost` options, `postComment(as)`).
- Produces:
  - `PostAsPicker({ identities, value, onChange, newPersonaHref })`: a `role="radiogroup"` labelled "Post as:" of pill buttons (`role="radio"`, avatar 28px with the persona ring / group square, name, small tag), and the link "+ New group profile" to `/g/{slug}/personas` when personas are allowed.
  - `Composer` gains `top?: ReactNode` (above the text) and `extra?: ReactNode` (under it); GroupPage passes the picker, the hint per identity (`composer.hint.group`, `composer.hint.persona` with the name, `composer.hint.asGroup`), the placeholder per identity, the pin checkbox (as the group only; `group.pinToTop`), and the submit label (`composer.publishAsGroup` for the group).
  - `IdentityProvider` gives `{ identities, commentAs, setCommentAs }` for one group wall; `Comments` shows the avatar button (aria-label "Comment as: {name}") that cycles the identities when the post's wall is that group, and posts with `as`.
- [ ] **Step 1: Write failing tests**: `the picker lists me and my personas, and the group for a moderator`; `posting as a persona sends its id as "as"`; `the pin checkbox shows only for the group`; `the choice is remembered for the group`.
- [ ] **Step 2: Run**: FAIL.
- [ ] **Step 3: Implement**. On phone widths the picker wraps (as `m/MPostAs.dc.html` shows).
- [ ] **Step 4: Run** `pnpm --filter frontend test`, `build`, `lint`: PASS.
- [ ] **Step 5: Commit** `feat(frontend): post and comment in a group as a persona or as the group`.

### Task 10: Persona pages and the group setting

**Files:**
- Create: `apps/frontend/src/pages/PersonasPage.tsx` (+ css), `apps/frontend/src/pages/PersonaPage.tsx` (+ css)
- Modify: `apps/frontend/src/App.tsx` (routes `g/:slug/personas`, `persona/:name`), `apps/frontend/src/pages/GroupSettingsPage.tsx` (switch "Allow group profiles"), `apps/frontend/src/pages/GroupPage.tsx` (a "Group profiles" entry in the membership menu), locales, `apps/frontend/README.md`
- Test: `apps/frontend/src/pages/PersonasPage.test.ts`

**Interfaces:**
- Consumes: Task 8 `lib/personas.ts`, media upload (`lib/media.ts`), `ConfirmDialog`, `TextField`, `TextAreaField`.
- Produces:
  - `PersonasPage` (`Personas.dc.html`, `m/MPersona.dc.html`): the form (avatar: upload a photo or pick one of the 4 accents; name with counter "n of 50"; bio with counter "n of 500"; "Who can see it's you" radio cards: all members / moderators only, with "Group moderators always see…" and the server note; the scope note), the live preview (post, card, comment; "View as member / moderator"), the list "Your profiles in this group" with Edit and Delete (ConfirmDialog with `personas.deleteBody`), "+ Add a profile" with "Up to 3 profiles per group", and the "turned off" notice. Errors shown under the form from `ApiError.code` (`PERSONA_LIMIT`, `PERSONAS_OFF`, `NOT_A_MEMBER`).
  - `PersonaPage`: the card (cover band in the accent, avatar with ring, name + chip, "Group profile in {group} · since {month year}", bio or "No bio yet.", the played-by line per `writtenBy`, or "Main profile hidden."), "Edit" for the owner.
  - Group settings: the switch, saved with `updateGroup(slug, { personasAllowed })`.
- [ ] **Step 1: Write failing tests**: `creating a persona sends the draft and lists it`; `a fourth is refused with the limit message`; `deleting asks first`; `the form explains when personas are off`.
- [ ] **Step 2: Run**: FAIL.
- [ ] **Step 3: Implement**; strings in both languages; update `apps/frontend/README.md` (pages list) and the root `README.md` roadmap (tick personas).
- [ ] **Step 4: Run** `pnpm --filter frontend test`, `build`, `lint`; `pnpm test` and `pnpm lint` at the root: PASS.
- [ ] **Step 5: Commit** `feat(frontend): create and manage group profiles, a profile's page, and the group setting`.

### Task 11: Whole-branch review and the two-person test

- [ ] **Step 1:** Whole-branch review by one fresh reviewer (most capable model) against this plan and its Review Focus; fix what it confirms; commit.
- [ ] **Step 2:** In the real app (backend `start:dev`, frontend `dev`), with the Playwright browser tools: two browser contexts, two people. A makes a group (personas on), B joins; B creates a persona with "moderators only", posts and comments as it; A (owner, so a moderator) sees "played by B · only moderators see this"; B switches to "all members"; a third viewer signed out sees no owner. A posts as the group with "Pin", B sees it first and pinned with no author; A unpins. B deletes the persona: posts show "Deleted profile". A turns personas off: B's "+ New group profile" form shows the notice. Phone width (390px): the picker wraps, the form fits.
- [ ] **Step 3:** Report to the user: what was built, the calls made (Decisions, "Calls made here"), test results.
