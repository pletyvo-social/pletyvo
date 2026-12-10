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
| Post | `{base}/posts/{id}`, `id` is the post's UUIDv7 |
| Actor's inbox | `{base}/users/{username}/inbox`, `{base}/groups/{slug}/inbox` |
| Actor's outbox | `{base}/users/{username}/outbox`, `{base}/groups/{slug}/outbox` |
| Actor's followers | `{base}/users/{username}/followers`, `{base}/groups/{slug}/followers` |
| Actor's following | `{base}/users/{username}/following`, `{base}/groups/{slug}/following` |
| Shared inbox | `{base}/inbox` |
| WebFinger | `{base}/.well-known/webfinger` |
| NodeInfo discovery | `{base}/.well-known/nodeinfo` |
| NodeInfo document | `{base}/nodeinfo/2.1` |

These paths are served at the root, outside the client API's `/api/v1`:
their controllers declare `version: VERSION_NEUTRAL` (see `src/app.setup.ts`).

A post's address doesn't depend on its author or wall, so it stays the same
wherever the post is shown.

## Names

Usernames and group slugs share one namespace, because a WebFinger lookup
(`acct:name@domain`) doesn't say whether it is looking for a person or a group.
A name taken by a person can't be a group's slug, and the other way round.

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
instead, and the app's route keeps working. Key ids (`publicKey.id`,
`assertionMethod`) are fragments of the actor's address and are fixed together
with federation.
