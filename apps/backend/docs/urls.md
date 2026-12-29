# Canonical URLs

Every local person, group and post has a public address that other servers
store as its ActivityPub id. **These addresses never change** once a server
federates: changing one breaks every follow, reply and mention that points at
it. Choose `INSTANCE_DOMAIN` and `INSTANCE_URL` before the first account is
created.

All of them are built by `InstanceUrls` (`src/instance/instance-urls.ts`) from
`INSTANCE_URL` and `INSTANCE_DOMAIN`. Nothing else in the code assembles them
by hand.

In the table, `{base}` is `INSTANCE_URL` (`https://example.org`) and `{domain}`
is `INSTANCE_DOMAIN` (`example.org`).

| What | Address |
| --- | --- |
| Person (ActivityPub id) | `{base}/users/{username}` |
| Person's handle | `@{username}@{domain}` (WebFinger `acct:{username}@{domain}`) |
| Group (ActivityPub id) | `{base}/groups/{slug}` |
| Group's handle | `@{slug}@{domain}` (WebFinger `acct:{slug}@{domain}`) |
| Persona (ActivityPub id) | `{base}/personas/{name}`, `name` made up here (`p_` and 12 letters and digits) |
| Persona's handle | `@{name}@{domain}` (WebFinger `acct:{name}@{domain}`) |
| Post | `{base}/posts/{id}`, `id` is the post's UUIDv7 |
| Actor's inbox | `{base}/users/{username}/inbox`, `{base}/groups/{slug}/inbox`, `{base}/personas/{name}/inbox` |
| Actor's outbox | `{base}/users/{username}/outbox`, `{base}/groups/{slug}/outbox` |
| Actor's followers | `{base}/users/{username}/followers`, `{base}/groups/{slug}/followers` |
| Actor's following | `{base}/users/{username}/following`, `{base}/groups/{slug}/following` |
| Shared inbox | `{base}/inbox` |
| WebFinger | `{base}/.well-known/webfinger` |
| NodeInfo discovery | `{base}/.well-known/nodeinfo` |
| NodeInfo document | `{base}/nodeinfo/2.1` |

These paths are served at the root, outside the client API's `/api/v1`, by
Fedify (`src/federation/`), whose middleware `configureApp()` mounts ahead of
Nest's. For Fedify, a local actor's identifier is its path below `{base}`
(`users/{username}`, `groups/{slug}`, `personas/{name}`), so people, groups
and personas share its one actor route, `/{+identifier}`.

A post's address doesn't depend on its author or wall, so it stays the same
wherever the post is shown.

A comment by someone on another server, deleted here from a post, is told
to its author's inbox with a `Remove` by the post's author, or by the group
when the post is on a group's wall (object: the comment, target: the post),
whose id is
`{post}#removes/{comment id}`.

## Encrypted messages

Encrypted messages go between Pletyvo servers only. A message's id and the
addresses one server asks another at are fixed like the rest:

| What | Address |
| --- | --- |
| Message (its id between servers) | `{base}/e2ee/messages/{id}`, `id` is the message's UUIDv7 |
| The `Create` that sends a message, the `Delete` that takes it back | `{message}#create`, `{message}#delete` |
| A reaction to a message (the `EmojiReact` that carries it) | `{base}/e2ee/reactions/{id}`, `id` is new (UUIDv7) with each change of the reaction |
| The `Accept` of a chat request | `{base}/e2ee/conversations/{id}#accept`, `id` is the conversation's UUIDv7 on the accepting server |
| A person's key record | `{base}/e2ee/keys/{username}`, with `?version=` for an older key version |
| A chat key | `{base}/e2ee/chat-keys/{keyId}`, `keyId` as messages name it |
| What a person sent who asks | `{base}/e2ee/outbox/{username}`, in pages (`?after=`, `?limit=`) |
| An encrypted file of a message | `{base}/e2ee/files/{id}`, `id` as the message's `attachments` name it; one a person here sends to a group chat elsewhere, for its owner |

A message's address is an id alone, as are those of its activities:
nothing answers there. A message travels as a `Create` of a `ChatMessage`
whose `mediaType` is `application/vnd.pletyvo.e2ee-message+json`, to the
other person's own inbox, never a shared one (`MessageFederation`).

One that arrives is taken when its id is on its sender's server, it is
attributed to who sent it, and it is for one person here alone
(`RemoteMessages`). An `Accept` and a `Delete` name a message by that id:
the first says the request it opened was accepted, the second takes it
back. What a delivery lost is read from the other server's outbox when the
chat is next opened (`CatchUp`), and a file is fetched from its sender's
server when a device first asks for it.

The last four are what one server asks another, in the name of its own
person (`RemoteE2ee`). They are answered by Nest
(`E2eeFederationController` in `src/federation/`), not by Fedify, and only
to a `GET` with an HTTP Signature by the key of an actor of another server: `401` without one, and `404` for whatever that actor may
not have, whatever the reason (nobody there, a block, a hidden profile). A
key record's current version is for any signed actor the person has not
blocked; the rest is for the other person of the conversation alone. Other
software has none of these addresses, which is what keeps encrypted
messages between Pletyvo servers: without a key record nothing is ever sent.

## Encrypted group chats with people of other servers

A person of another Pletyvo server can be in an encrypted group chat here.
Their server says it takes part in NodeInfo
(`metadata.pletyvo.groupChats: 1`), relays what they ask, signed with their
key, and this server answers as the group's authority
(`GroupChatsApiController` in `src/group-chats/`, answered by Nest). The rules
for a request are those of the next section: an HTTP Signature by the key of a
person of another server (`401 SIGNATURE_REQUIRED` without one), a body
covered by `Content-Digest`, no answer kept by a shared cache. A person sees
only the chats they are in or invited to; any other is
`404 GROUP_CHAT_UNAVAILABLE`.

| What | Address |
| --- | --- |
| The person's group chats here | `GET {base}/group-chats-api/chats` |
| One with its people | `GET {base}/group-chats-api/chats/{id}` |
| Join it | `POST {base}/group-chats-api/chats/{id}/join` |
| Leave it, decline its invitation | `POST {base}/group-chats-api/chats/{id}/departures`, `{"proof"}` |
| Mute, unmute it | `PUT {base}/group-chats-api/chats/{id}/notifications`, `{"muted"}` |
| Mark it read | `POST {base}/group-chats-api/chats/{id}/read`, `{"upTo"}` |
| Its chat keys, a new one | `GET`, `POST {base}/group-chats-api/chats/{id}/keys` |
| Its encrypted name and picture, the same under a new chat key | `GET`, `PUT {base}/group-chats-api/chats/{id}/profile` |
| Key records of its people | `POST {base}/group-chats-api/chats/{id}/records`, `{"of"}` |
| Its messages | `GET {base}/group-chats-api/chats/{id}/messages` (`?before=` or `?after=`, `?limit=`) |
| Send one | `POST {base}/group-chats-api/chats/{id}/messages` |
| Delete one's own | `DELETE {base}/group-chats-api/chats/{id}/messages/{messageId}` |
| React to one, take it back | `PUT`, `DELETE {base}/group-chats-api/chats/{id}/messages/{messageId}/reaction` |
| The reactions to one | `GET {base}/group-chats-api/chats/{id}/messages/{messageId}/reactions` |
| Hand it an encrypted file, which this server then fetches | `POST {base}/group-chats-api/chats/{id}/attachments`, `{"id", "size"}` |
| Whether the person may have a file, the file | `GET {base}/group-chats-api/chats/{id}/attachments/{attachmentId}`, and `/content` below it |
| The person's new key record, which takes them out of the chats here | `PUT {base}/group-chats-api/record` |

What happens in a chat is told to the servers of its people through the
outbox (`GroupChatNotices`), as an `Update` by the chat's owner of a
`ChatMessage` whose `mediaType` is `application/vnd.pletyvo.group-chat+json`.
Its id is `{owner}#group-chats/{outbox message id}`, and the object's the same
with `/notice` after it; nothing answers at either. The `content` is JSON
(`groupNoticeSchema`): what happened, by ids, and where each person of that
server stands (`null` for someone no longer in it), as of `at`. What goes
where, and what happens when a server is down, is in
[How two servers talk](../../../docs/guide/federation.md#group-chats).

## Members of groups on other servers

A person of another Pletyvo server can be a member of a group here. Their
server says it can in NodeInfo (`metadata.pletyvo.groupMembers`: 1 for
reading, liking and plain comments, 2 for all below but videos, 3 for
videos too),
relays what they ask, signed with their key, and this server answers as the
group's authority (`GroupMembersApiController` in `src/groups/`, answered by
Nest, outside the client API). Every request carries an HTTP Signature by
the key of a person of another server, one with an address
(`401 SIGNATURE_REQUIRED` without one, and for a group or an actor without
an address); a `POST`, `PUT` or `DELETE` covers its body with
`Content-Digest`.
The person is treated as someone without an account here, by the same
rules. No answer may be kept by a shared cache.

| What | Address |
| --- | --- |
| The group, as the person may see it | `GET {base}/group-members-api/groups/{slug}` |
| Its posts the person may read | `GET {base}/group-members-api/groups/{slug}/posts` (`?cursor=`, `?limit=`) |
| Its members, unless it hides them; its requests, invitations and bans, for its moderators and up | `GET {base}/group-members-api/groups/{slug}/members` (`?status=`, `?cursor=`, `?limit=`) |
| Change its settings and pictures, for its admins and owners | `PATCH {base}/group-members-api/groups/{slug}` |
| Invite someone, for its moderators and up | `POST {base}/group-members-api/groups/{slug}/invitations`, `{"handle"}` |
| Approve, ban or give a role | `PATCH {base}/group-members-api/groups/{slug}/members/{@name@server}`, `{"status"}` or `{"role"}` |
| Remove, refuse, take back an invitation, lift a ban | `DELETE {base}/group-members-api/groups/{slug}/members/{@name@server}` (`?expect=`) |
| Join, ask to join, accept an invitation | `POST {base}/group-members-api/groups/{slug}/join` |
| Leave, take back a request, turn down an invitation | `POST {base}/group-members-api/groups/{slug}/leave` (`?expect=`) |
| Likes and comments of up to 50 posts | `POST {base}/group-members-api/posts/state`, `{"uris": [...]}` |
| Like, take back a like | `PUT`, `DELETE {base}/group-members-api/posts/like?uri=` |
| A post's comments | `GET {base}/group-members-api/posts/comments?uri=` |
| Who reacted to a comment | `GET {base}/group-members-api/comments/reactions?uri=` (`?cursor=`, `?limit=`) |
| Comment | `POST {base}/group-members-api/posts/comments`, `{"uri", "content", "media", "sticker", "as", "draft"}` |
| Post | `POST {base}/group-members-api/groups/{slug}/posts`, `{"content", "media", "sticker", "visibility", "as", "pinned", "draft"}` |
| The sticker packs its members send from | `GET {base}/group-members-api/groups/{slug}/stickers` |
| Whom the person may write as there: their personas, the group | `GET {base}/group-members-api/groups/{slug}/identities` |
| Make a persona there | `POST {base}/group-members-api/groups/{slug}/personas`, `{"name", "bio", "avatar", "accent", "ownerVisibleTo"}` |
| See, change or delete a persona | `GET`, `PATCH` or `DELETE {base}/group-members-api/personas/{name}` |
| Edit one's own post or comment | `PATCH {base}/group-members-api/posts?uri=`, `{"content"}` |
| Delete a post, one's own or as a moderator | `DELETE {base}/group-members-api/posts?uri=` |
| Pin what the group wrote, unpin it | `PUT`, `DELETE {base}/group-members-api/posts/pin?uri=` |
| React to a comment, take it back | `PUT` (`{"emoji"}`), `DELETE {base}/group-members-api/comments/reaction?uri=` |
| Delete one's own comment | `DELETE {base}/group-members-api/comments?uri=` |

Pictures (`media`, and a `sticker` of the asking server) are sent as their
addresses, `{"url", "alt"}`: the group's server copies all of them before it
stores the post, or posts nothing (422 `PICTURES_UNAVAILABLE`). A video in a
post's `media` also has `video`, and its `url` is then its poster. A sticker of
the group's packs is sent as its `{"id"}`.

`draft` is the asking server's own id (a UUID) of what the person writes: sent
again within a week, it is stored once and answered as it is now. Posts and
comments carry it back to that server alone, and only when the person wrote
as themselves.

Posts and comments are named by their ActivityPub id (`uri`). What the
group's moderators decide goes the other way, from the group's actor to the
person's inbox, through the outbox (`GroupMembershipFederation`):

| Decision | Activity | Its id |
| --- | --- | --- |
| Invited | `Invite` (object: the group, target: the person) | `{group}#invitations/{membership id}` |
| A request approved | `Accept` of the person's `Join` of the group | `{group}#accepts/{outbox message id}` |
| A request refused, an invitation taken back | `Reject` of the `Join`, or of the `Invite` | `{group}#rejects/{outbox message id}` |
| Kicked or banned | `Remove` (object: the person, target: the group) | `{group}#removes/{outbox message id}` |
| Another role | `Update` (object: the group, target: the person) | `{group}#roles/{outbox message id}` |

Each names the membership it is about in `instrument`:
`{group}#memberships/{membership id}/{revision}`, without the revision when
the membership ended (`Reject`, `Remove`).

What a member would be notified of here goes to their inbox the same way,
as an `Announce` by the group (`{group}#notices/{outbox message id}`), to
servers whose `groupMembers` is 2 or more (`GroupNotices`). `to` is the
member, `target` their post or comment it is about (the group, for a request
to join), and `object` what happened, embedded whole:

| What | `object` | Its id |
| --- | --- | --- |
| A comment, an answer | `Create` of the `Note` | `{group}#comments/{comment id}` |
| A like | `Like` | `{group}#likes/{actor id}/{post id}` |
| A reaction | `EmojiReact` | `{group}#reactions/{actor id}/{comment id}` |
| A share | `Announce` | `{group}#shares/{share id}` |
| Someone asks to join | `Join` | `{group}#requests/{membership id}` |
| Any of these is over | `Undo` of it; `Delete` of a comment | `{group}#undos/{outbox message id}` |

`published` says when: of two about the same thing, the later one holds.

## People of other servers

A person of another Pletyvo server can open the page of a person here.
Their server says it can show such pages in NodeInfo
(`metadata.pletyvo.profiles`, 1 for now), relays what they ask, signed with
their key, and this server answers for the person here
(`PeopleApiController` in `src/profiles/`, answered by Nest, outside the
client API), by the same rules as the group API above: an HTTP Signature
by a person of another server with an address
(`401 SIGNATURE_REQUIRED` without one), and no answer kept by a shared
cache. The person who asks sees what a visitor sees: a profile for people
signed in here or friends only, a banned person, or nobody by that name are
all `404 PROFILE_NOT_FOUND`. A friend (both follows accepted) also reads the
friends-only posts the person wrote on their own wall, as `followers`, and
sees a profile hidden from the others: of its wall, the person's own posts,
all as `followers`.
Posts that stay on the wall (`wall_only`) are never answered.

| What | Address |
| --- | --- |
| The person, as the asking person may see them | `GET {base}/people-api/people/{username}` |
| Their posts the asking person may read | `GET {base}/people-api/people/{username}/posts` (`?cursor=`, `?limit=`) |
| Their albums | `GET {base}/people-api/people/{username}/albums` |
| An album with its photos | `GET {base}/people-api/albums/{id}` |
| The pictures of their posts | `GET {base}/people-api/people/{username}/photos` (`?cursor=`, `?limit=`) |

The likes and comments of their posts, a post's comments, and who reacted
to a comment, are read from the group API's routes, which answer for posts on a person's wall
here too: `POST {base}/group-members-api/posts/state`,
`GET {base}/group-members-api/posts/comments?uri=` and
`GET {base}/group-members-api/comments/reactions?uri=`. Liking and commenting
go over ActivityPub, as for any post from another server; the group API's
other post routes stay for groups' walls. So the asking server counts and
shows its own people's comments as it keeps them (one still on its way,
or refused, isn't there yet), `posts/state` also says how many of each
post's comments people of the asking server wrote
(`commentsFromAskingServer`).

A change of a local person's or group's name, bio, avatar or cover goes to
the servers that show them as an `Update` of their actor document, from the
actor itself, through the outbox (`ActorFederation`). Its id is
`{actor}#updates/{outbox message id}`.

## Keys

Each local actor has two key pairs (`actor_keys`), RSA-2048 first and
Ed25519 second. The actor document publishes them under ids that are
fragments of its address, fixed like the address:

| Id | Key | Used for |
| --- | --- | --- |
| `{actor}#main-key` | RSA | `publicKey`: HTTP Signatures (and Linked Data Signatures) |
| `{actor}#multikey-1` | RSA | `assertionMethod` |
| `{actor}#multikey-2` | Ed25519 | `assertionMethod`: Object Integrity Proofs (FEP-8b32) |

`{actor}` is the actor's id (`{base}/users/{username}` or
`{base}/groups/{slug}`). Fedify numbers the keys by position, so the RSA pair
must stay first and the Ed25519 one second.

## In a browser

ActivityPub clients ask for `application/activity+json` or
`application/ld+json`. Anything else (a browser) is redirected (302) to the
web app, which may change: `{base}/users/{username}` to
`{FRONTEND_ORIGIN}/u/{username}`, `{base}/groups/{slug}` to
`{FRONTEND_ORIGIN}/g/{slug}`, `{base}/personas/{name}` to
`{FRONTEND_ORIGIN}/persona/{name}`, `{base}/posts/{id}` to `{FRONTEND_ORIGIN}/p/{id}`.
Actors and posts give their own address as `url`, so links from other
servers follow wherever the web app moves.

## Names

Usernames, group slugs and persona names share one namespace, because a
WebFinger lookup (`acct:name@domain`) doesn't say whether it is looking for a
person, a group or a persona. A name taken by a person can't be a group's
slug, and the other way round. Persona names are made up by the server, never
from their owner's name, so they tell nothing of who plays them.

- Pattern: `^[a-z0-9_]{3,30}$`. Input is trimmed and lower-cased first, so
  `Ivan_K` becomes `ivan_k`.
- Reserved names (routes, roles and words that could impersonate the server)
  are refused: the list is `RESERVED_NAMES` in `src/instance/local-name.ts`.
- A name can't be changed after it is created: it is part of the address.

Remote actors (from other servers) keep the names their servers gave them, and
are identified by their ActivityPub id, not by their name.

## Not canonical

Media URLs and the web client's pages may change: other servers receive them
as links inside objects, not as ids. A picture's files are stored
under keys laid out as Mastodon's, `{kind}/{id in folders of three}/{variant}/{token}.webp`
(`avatars`, `covers` or `post_images`; `full` or `small`; 64 random bits), so
an id alone finds nothing. The app serves a file at `{base}/media/{key}`; with
`MEDIA_PUBLIC_URL` set, links point to `{MEDIA_PUBLIC_URL}/{S3_PREFIX}{key}`
instead, and the app's route keeps working.
