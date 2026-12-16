# End-to-end encrypted messages: design

Date: 2026-12-16. Status: approved. Branch: `feat/e2ee-messages`. Read once by a reviewer as a builder would; its three questions are answered below (trust marks, people hidden from other servers, catch-up). Changed after Serhii's first read: anyone can write to anyone (requests and blocks), and encrypted files. Approved by Serhii on 2026-12-16, with files allowed on the public media address.

## Intent

Pletyvo's README promises that "messages will be end-to-end encrypted", and the roadmap lists "End-to-end encrypted private messages" as not done. Today there is no messaging at all: `/messages` is a placeholder page and the unread badge is a mock.

This work adds private messages between two people. The server stores them and passes them on, but it can never read them. The encryption must also hold against an attacker with a future quantum computer, including one who records ciphertext today to decrypt it later.

It serves people on one Pletyvo server and people on two different Pletyvo servers. It does not serve people on other fediverse software.

## Decisions made with Serhii (2026-12-16)

These were asked and answered. Do not reopen them.

1. **Only Pletyvo servers.** No messaging with other software (Mastodon, Emissary, Bonfire, ...).
2. **1:1 chats only** in this version.
3. **Recovery key and server-side storage.** A person saves a recovery key at setup. Their keys are kept on their server, encrypted with it. A new device enters the recovery key and reads the whole history.
4. **Messages live in a `messages` table as ciphertext** and are lazy loaded, page by page.
5. **One key per chat, sealed rows** (the "chat key" design below), not MLS.
6. **The frontend comes later**, when Serhii connects the account that can read the design. This work writes a frontend TODO instead of screens.
7. **The client-side crypto is built now** as a package with no UI (`packages/e2ee`), so the tests prove that two people really exchange encrypted messages.
8. **Lost messages heal themselves.** Between servers, pushing stays the fast path, and a server also asks the other one for what it missed when a chat is opened. No delivery status in this version.
9. **Anyone can write to anyone**, not only friends, unless the other person blocked them or did not accept their chat request.
10. **Files are encrypted on the device, uploaded to the server's storage (S3), and decrypted on the device.**

Everything else in this document is my proposal and is marked "my call" where it is a real choice.

## Goals

- Two people exchange text messages and files that only their own devices can read.
- Anyone can write to anyone. A first message from someone who is not a friend is a request, which the other person accepts, declines or answers with a block.
- Confidentiality is post-quantum: every key agreement uses ML-KEM-768 together with X25519, and all bulk encryption is AES-256.
- Authentication is post-quantum too: every signature is Ed25519 together with ML-DSA-65. Both must verify.
- History is stored on the server as ciphertext and loads lazily, newest first.
- A new device gets everything back with the recovery key alone.
- It works across two Pletyvo servers with the same guarantees.
- The backend, the crypto package and their tests are complete. The frontend can be built from the TODO without changing the API.

## Non-goals (this version)

- Group chats.
- Anything the server would have to see a file for: thumbnails or previews made by the server, scanning, re-encoding. Devices make their own previews.
- Voice and video calls.
- Messaging with other fediverse software, and the SWICG "MLS over ActivityPub" wire format.
- Forward secrecy and automatic key rotation (see "Security").
- Editing, reactions, read receipts shown to the other person, typing indicators. The message format leaves room for them.
- Delivery status ("delivered", "not delivered") and resending by hand.
- Linking a new device from an old one (QR code). The recovery key is the only way in.
- Keeping history after a key reset. A reset starts over.
- Key transparency (a public log of keys).
- Blocking outside messages. A block made here stops messages only; posts, comments and friend requests are untouched.
- A setting for who may send chat requests (everyone, friends, nobody).
- Reporting a message to moderators.
- Any screen in `apps/frontend`.

## Anti-goals

Any of these makes the work a failure even if the tests pass.

- The server, its logs, its queue, its storage or its database ever hold a message's text, a file's content or name, a file key, a chat key, a root secret or a recovery key in readable form.
- A message is sent unencrypted, or with weaker encryption, because something was missing.
- A message or a key leaves for a server that is not Pletyvo.
- The activity log records ciphertext, keys, handles or message sizes. It records ids only, as everywhere else.
- A third-party service is involved (no CDN, no key server, no telemetry).

## Constraints

- Backend rules in `apps/backend/AGENTS.md`: Zod validation everywhere, `@ApiRoute()` on every route, hand-written migrations that run and revert on an empty database, UUIDv7 ids from `newId()`, `timestamptz`, errors and push texts through i18n keys in `en` and `uk`, `ActivityLog.record()` with ids only, tests for every changed behaviour, `pnpm openapi` after route changes.
- Federation goes through Fedify (2.4.6). What other servers must be told is recorded in the transactional outbox, in the transaction that makes the change.
- The repo is public and AGPL-3.0. No secrets.
- Node version from `.nvmrc` (26). ESM everywhere.
- The crypto must run unchanged in browsers (Chrome, Firefox, Safari) and in Node. Safari has no ML-KEM in WebCrypto, so the post-quantum parts run in JavaScript.

## Approaches

### How messages are encrypted

**A. One key per chat, sealed rows (picked).** Each chat has a random 256-bit key. It is wrapped to each person's post-quantum public key and signed by its creator. Every message is one AES-256-GCM row. Any device that has the person's keys reads the whole chat.

- For: it is the smallest design that meets the decisions. There is no per-device state, so there are no "this message cannot be decrypted on this device" failures. Stored history is exactly as safe as in B. Signatures happen once per chat key, so post-quantum signatures cost nothing per message.
- Against: no forward secrecy. Whoever gets a person's recovery key or an unlocked device, together with the database, reads their whole history, and their future messages until the keys are reset.

**B. MLS (RFC 9420) for delivery, plus a stored copy per person.** MLS carries messages between devices with keys that change over time. Each device then re-encrypts what it reads into `messages` for lazy loading.

- For: messages in transit stay safe if keys are stolen later. Each device is a visible member. It is ready for group chats and matches where the fediverse standard is going.
- Against: roughly three to four times the work. It depends on `ts-mls`, which has no security audit. It needs key packages, epochs and an ordering rule between servers. A person's stored copy appears only after one of their devices has been online. And the stored history is opened by the recovery key either way, so the extra protection covers only ciphertext in transit.

**C. MLS with history only on devices.** Ruled out by decision 3: a cleared browser would lose everything.

**D. Signal-style (PQXDH and a ratchet).** Ruled out: there is no maintained browser library, and it has the same conflict with stored history as B.

Serhii picked A on 2026-12-16 after seeing A and B side by side.

### How two Pletyvo servers pass messages (my call)

**Picked: ActivityPub activities with a private Pletyvo payload.** A message goes out as a `Create` of a `ChatMessage` to the other person's own inbox, through the outbox and Fedify's queue, like likes and friend requests do today. Public keys are read with a signed request. Each server keeps its own copy of the conversation for its own person.

- For: it reuses the signing, the queue, the retries, the ordering keys and the inbox checks that already exist and are tested. Each server can show its person's history while the other server is down.
- Against: a push is retried for a while and then given up, so on its own it can lose a message for good. The catch-up below (decision 8) covers that. The receiving side must drop duplicates and cope with a message arriving before its chat key.

**Not picked: a separate signed server-to-server API** ("B relays, A answers", as decided for groups). Messages need no single authority, because nothing has to be ordered or approved by one side. A second transport would have to be built and secured for no gain.

**Not picked: the SWICG MLS wire format.** Decision 1 removes the reason for it.

## How it works

### The keys a person has

A person turns messages on once. Their device then makes a **root secret**: 32 random bytes. Everything else is derived from it with HKDF-SHA-256 and a fixed label per key:

| Key | Algorithm | Public size | Used for |
| --- | --- | --- | --- |
| Signing key | Ed25519 and ML-DSA-65, always both | 32 + 1952 bytes | Signing the person's own key record and the chat keys they create |
| Encryption key | ML-KEM-768 with X25519 (the X-Wing construction) | 1216 bytes | Receiving chat keys |

A signature is the Ed25519 signature followed by the ML-DSA-65 signature (64 + 3309 bytes). It is valid only when both verify, so it holds as long as either algorithm does.

The device publishes an **account key record**: the person's actor URI, a key version (1, then 2 after a reset), the two public keys, and a signature over all of it made with the signing key. The record proves that the encryption key belongs with the signing key.

The server keeps every version of a person's record, not only the current one. Old chat keys were signed under old versions, and they must stay checkable after a reset.

The root secret never leaves a device unencrypted.

### Remembering other people's keys (my call)

A device must know that a key record really belongs to the person it names, on the first device and on every later one. Two things make that work.

- **Trust marks.** The first time a device sees another person's record, it accepts it and writes a trust mark: an HMAC-SHA-256 over that person's actor URI, key version and signing key, under a key derived from the person's own root secret. The mark is 32 bytes and is stored on the person's server. Only the person's own devices can make or check one. The server returns the mark together with the record. A new device derives the same key from the root secret, so it recognises every record an earlier device accepted.
- **What a device does with a record.** A valid mark: trusted. No mark and no other mark for that person: first contact, accept and write a mark. No valid mark, but a mark exists for another key or version of that person: their keys changed, so warn and wait for the person to accept. Accepting writes a new mark.

A server can hide marks, which turns a known person back into a first contact on a new device. It cannot forge one. "Security" says what that leaves open.

### The recovery key

At setup the device also makes a **recovery key**: 32 random bytes, shown to the person once as text to save. People do not choose it, so it cannot be guessed (my call: no passphrases in this version).

The device encrypts the root secret with a key derived from the recovery key (HKDF-SHA-256 with a random 16-byte salt, then AES-256-GCM, with the actor URI and key version as associated data). The server stores the salt and the encrypted bundle. It cannot open it.

A new device asks the server for the bundle, the person types the recovery key, and the device has the root secret, so it has every key and can read every chat.

Changing the recovery key re-encrypts the same root secret. Nothing else changes.

A **reset** (the recovery key and every device are lost) makes a new root secret and key version. Old chat keys can no longer be opened, so old messages stay unreadable for that person. The other person's device sees a new signing key and must warn about it.

### Chat keys

A chat between two people is encrypted with a **chat key**: 32 random bytes made by the device that sends the first message.

The device builds a **chat key envelope**:

- a key id (a UUID made on the device), the creator's actor URI and key version, the two members' actor URIs;
- one wrap per member: an ML-KEM-768 + X25519 encapsulation to that member's encryption key (1120 bytes), and the chat key encrypted with AES-256-GCM under a key derived from the shared secret (HKDF-SHA-256, with the key id, the member and their key version as context);
- the creator's signature over all of the above.

The creator wraps the key to themselves as well, so their other devices can open it.

The envelope also carries the time it was made, by the creator's clock. It is inside the signature.

A device that receives an envelope checks, in this order: the members are exactly itself and the other person of this conversation; the creator is one of them; the creator's key record of the version the envelope names is trusted (see "Remembering other people's keys"; the creator's own record when the creator is this person); the signature verifies under that record's signing key; then it opens its own wrap. An envelope that fails any check is ignored.

A conversation may have several chat keys. A new one is made when none can be used: after a reset by either person, or when two devices made one at the same moment. To send, a device uses the newest key whose wraps match both people's current key versions. "Newest" is by the signed creation time, then by key id, so a server cannot pick the key by reordering. To read, it uses the key the message names. Nothing has to be agreed between devices, so nothing can conflict.

### Messages

The readable payload is JSON: `{ "v": 1, "type": "text", "text": "...", "sentAt": "...", "attachments": [...] }`. `type` leaves room for edits and reactions later; `attachments` is described under "Files". Before encryption the payload is padded to a size bucket, so the ciphertext length does not give away the exact text length.

Each message has a **client id**: a UUID made on the sending device.

- The message key is HKDF-SHA-256 of the chat key with the client id as salt, so every message has its own key.
- The ciphertext is a random 12-byte nonce followed by AES-256-GCM of the padded payload.
- The associated data binds the key id, the client id and the sender's actor URI. A server cannot move a ciphertext to another message, another sender or another chat: decryption fails.

There is no signature per message. Only the two members hold the chat key, so a message that decrypts and names the other person as sender was written by them. A server cannot forge one.

The client id also makes sending safe to repeat: the server answers a second send of the same client id with the row it already has.

### Who can write to whom: requests and blocks

Decision 9 says anyone, unless blocked or not accepted. The details are my calls.

A conversation is either **accepted** or a **request**.

- Between friends it is accepted from the first message.
- Otherwise the first message opens a request. The other person sees it in a list of its own, apart from their chats, with the messages in it (their device can decrypt them). They can **accept**, **decline** or **block**.
- Answering a request accepts it. So does becoming friends.
- While a request waits, the person who opened it can send at most 5 messages and no files. The other person gets one notification for the request, not one per message.
- **Declining** closes the conversation for the person who asked: nothing they send after that reaches the decliner, and they are not told (on their side it keeps waiting, within the same limit of 5 messages). The request and its messages disappear from the decliner's side for good. Only the decliner can reopen it, by writing first, and then it is accepted at once.
- **Blocking** someone means the blocker's server refuses everything from them about messages: opening a conversation, sending, and the blocker's key record. What their server sends is dropped. The blocked person is not told: what they send meanwhile is kept for their own history only and never reaches the blocker, also after an unblock. History both already have stays readable. Unblocking puts things back as they were.
- Once accepted, a conversation stays accepted. Unfriending does not close it; blocking does.

Requests are the opening for spam, and the server cannot read what a stranger sends. So: a rate limit on opening requests, the cap of 5 messages, no files, and one notification.

### Files

A file is encrypted on the device before it leaves it, kept as ciphertext, and decrypted on the device that reads it.

- **On the device.** Each file gets its own random 32-byte key. The file is encrypted with AES-256-GCM in chunks of a fixed size, each chunk bound to its position and the last one marked, so a device can handle a large file piece by piece and a server cannot cut, reorder or splice it. The format carries a version.
- **Upload.** The device uploads the ciphertext to its own server, for one conversation. The server stores it in the storage the instance already uses for media (`MEDIA_STORAGE`: S3 in production, a local folder in development) under a prefix of its own, at a path with a random part of at least 128 bits and no file name or type, and answers an attachment id. My call: the upload goes through the backend, not straight from the browser to the bucket, so the limits and permissions stay in one place.
- **In the message.** The encrypted payload lists each attachment: its id, the file key, the name, the type, the size, and whatever the device adds for a preview (a small encrypted thumbnail is just another attachment). The message row also lists its attachment ids outside the ciphertext, so the server can tie files to messages: it checks that the sender uploaded them to this conversation and that no other message uses them, deletes them with the message, and removes uploads no message claimed within a day, as `media.cleanup` does for pictures.
- **Download.** The file is served like other media: from `MEDIA_PUBLIC_URL` when the instance has one, by the app otherwise. Serhii's call (2026-12-16): the public media address is fine, because the file is encrypted and its path cannot be guessed. The server hands the link only to the two people of the conversation. Whoever has a link gets ciphertext, which is useless without the file key inside the encrypted message.
- **Limits (my calls).** 25 MiB per file, 10 files per message, files only in accepted conversations, and a rate limit on uploads.

The server learns that a message has files, how many and how big. It learns nothing about what they are, and it cannot scan them.

### What the server stores

New tables (the builder settles exact columns and constraint names):

| Table | Holds |
| --- | --- |
| `e2ee_accounts` | Account key records, one row per person and key version: the two public keys and the record's signature. For a local person, the current version also holds the recovery salt and the encrypted root bundle. For a person on another server, the row says when it was last fetched. No version is ever removed, so a chat key stays checkable. (Settled while planning the build: one table for both.) |
| `e2ee_trust_marks` | A local person's trust marks: the person they are about, the key version, the 32-byte mark. |
| `conversations` | One row per pair of actors on this server: the two actor ids in a fixed order (unique), who opened it, when it was accepted or declined, the last message's id and time. |
| `blocks` | Who blocked whom, and when. Enforced for messages only in this version. |
| `message_attachments` | One row per uploaded or announced file: id, conversation, uploader, the message that uses it (empty until one does), where it is stored (empty for a file on another server not fetched yet), its size, and for a file from another server its id there. |
| `conversation_participants` | One row per local person in a conversation: the id of the last message they read. When the other person is on another server: how far the catch-up has got, and when it last asked. |
| `conversation_keys` | The chat key envelopes of a conversation, as received: key id, conversation, creator and the creator's key version, the signed envelope. |
| `messages` | One row per message: id (UUIDv7 from `newId()`, which gives the order and the paging), conversation, sender actor, client id, key id, ciphertext, its permanent federated `uri`, `created_at`, `deleted_at`. |

Notes:

- `messages.key_id` has no foreign key: between servers a message may arrive before its chat key.
- `(conversation, sender, client id)` is unique, and so is `uri`. Both make duplicates harmless.
- A deleted message keeps its row with `deleted_at` set and the ciphertext removed, so devices that were offline learn of the deletion when they load the page.
- When both people are on this server there is one conversation, one set of keys and one row per message, shared by both. When one person is elsewhere, each server keeps its own copy.

The server sees who talks to whom, when, and roughly how long a message is. It sees no text.

### Client API (`/api/v1`)

All routes need a signed-in person. Bodies carry bytes as base64url strings.

Keys:

| Route | Does |
| --- | --- |
| `GET /e2ee/account` | The person's own actor URI, their key record and their recovery salt and bundle. Always `200`: the record and the recovery are `null` before setup. (Settled while building: a device must know its own actor URI to sign its first record, and no other route says it. `404 E2EE_NOT_SET_UP` is what `PUT /e2ee/account/recovery` answers before setup.) |
| `PUT /e2ee/account` | First setup, or a reset. Takes the key record and the recovery bundle. A reset must name the current key version, so two devices cannot both "set up" and overwrite each other (`409`). |
| `PUT /e2ee/account/recovery` | Replaces the recovery salt and bundle (a changed recovery key). |
| `GET /e2ee/keys/{handle}` | Someone's current account key record, local or on another Pletyvo server, with the person's own trust mark for it when there is one. `404` when they have not turned messages on, their server does not offer it, or they blocked the person asking. |
| `PUT /e2ee/trust/{handle}` | Stores the person's trust mark for a key version of someone. Writing the same mark again changes nothing. |

Conversations and messages:

| Route | Does |
| --- | --- |
| `GET /conversations` | The person's conversations, newest activity first, paged: the other person's summary, the state (accepted, a request they received, a request they sent), last message id and time, unread count. Accepted chats and received requests are asked for separately. |
| `POST /conversations` | Opens (or returns) the conversation with someone, by handle: accepted between friends, a request otherwise. |
| `GET /conversations/{id}` | One conversation of the person's. (Added while building: a link or a push opens a conversation by id, and the lists leave out one with no message yet.) |
| `POST /conversations/{id}/accept`, `POST /conversations/{id}/decline` | Answers a request the person received. |
| `GET /blocks`, `PUT /blocks/{handle}`, `DELETE /blocks/{handle}` | The people the person blocked; blocking and unblocking. |
| `POST /conversations/{id}/attachments` | Uploads one encrypted file for this conversation. Answers its attachment id. |
| `GET /conversations/{id}/attachments/{attachmentId}` | Where the encrypted file is (its link), for the two people of the conversation. For a file from another server it fetches the file first when this server has no copy yet. |
| `GET /conversations/{id}/keys` | The chat key envelopes of the conversation. With each: its creator's key record of the version it was signed under, and the person's trust mark for that record when there is one. It needs only that the person is in the conversation, so history stays checkable after unfriending or a reset. |
| `POST /conversations/{id}/keys` | Adds a chat key envelope. Refused when a wrap names a key version that is not the member's current one (`409`), so no key is made for outdated keys. |
| `GET /conversations/{id}/messages?before=&after=&limit=` | A page of message rows, newest first with `before` (lazy loading), oldest first with `after` (catching up). |
| `POST /conversations/{id}/messages` | Sends: client id, key id, ciphertext, attachment ids. Answers the stored row. Repeating a client id answers the same row. |
| `DELETE /conversations/{id}/messages/{messageId}` | The sender deletes their message for both people. |
| `POST /conversations/{id}/read` | Marks everything up to a message as read. |
| `GET /conversations/unread-count` | The number of unread messages in accepted chats, and the number of waiting requests, for the badges. |

Rules (my calls):

- **Who may send** follows "Who can write to whom": not blocked, and the conversation accepted or a request of the sender's own that still waits and is under its cap. Friendship (`FollowsService.friendship()` is `friends`) only decides whether a new conversation starts accepted.
- **People hidden from other servers.** A person whose profile other servers cannot see sends nothing to other servers today, and what other servers send them is ignored. Messages follow that rule: they cannot open a conversation with, or send to, someone on another server (an error code of its own, for the frontend to explain), their server answers no key record for them, and incoming messages for them are ignored. Chats with people on their own server work as for anyone.
- The server checks shapes and sizes with Zod (exact key and signature lengths, a 32 KiB limit on a message's ciphertext, a 16 KiB limit on an envelope). It does not verify signatures or decrypt anything. Devices verify everything, because the server is the party they do not trust.
- Rate limits for sending, opening conversations, fetching keys and changing the account record, in the style of `src/rate-limit`.
- New `ActivityEvent` names, ids only: turning messages on, a reset, a changed recovery key, a conversation opened, a request accepted, a request declined, someone blocked, someone unblocked, a chat key added, a file uploaded, a message sent, a message deleted.

### Live events and push

- The existing stream (`GET /api/v1/notifications/stream`) gets new events, so a tab still holds one connection: a new message (conversation id and message id), a deleted message, a new chat key, a new request, a request of the person's own that was accepted, and "read" from another tab. `NotificationStream` already fans out through Redis to every instance.
- Web push gets a new kind, `message`. It says who wrote, never what: the title is the sender's name, the body is a fixed line ("New message" / «Нове повідомлення») through i18n. It opens `/messages/{conversation id}`. A request pushes once, when it opens, with a line of its own ("wants to write to you"), and not again for its later messages. The app badge counts unread notifications plus unread messages. People can turn message pushes off in their notification settings (on by default).

### Between two Pletyvo servers

Alice is on server A, Bob on server B. The diagram shows two friends; for people who are not friends the same steps open a request.

```mermaid
sequenceDiagram
  actor Alice
  participant A as Server A
  participant B as Server B
  actor Bob

  Alice->>A: GET /e2ee/keys/@bob@b
  A->>B: signed GET Bob's key record
  B-->>A: record (Bob has not blocked Alice)
  A-->>Alice: record
  Note over Alice: verify, make chat key, wrap to Bob and to herself, sign
  Alice->>A: POST keys (envelope), POST messages (ciphertext)
  A->>B: Create(ChatMessage) to Bob's inbox
  B->>A: signed GET the chat key the message names
  A-->>B: envelope
  B->>Bob: live event, push
  Bob->>B: GET keys, GET messages
  Note over Bob: verify envelope, open wrap, decrypt
```

- **Key records.** Each server answers a signed `GET` for a local person's account key record, at a fixed address on the person's server (`{base}/e2ee/keys/{username}`), for the current version or a named one. It answers the current version to any signed actor the person has not blocked, an older version only to the other member of a conversation that has a chat key signed under it, and `404` otherwise. The record holds public keys only. A's backend fetches it on Alice's behalf, so Alice's browser never contacts B. A caches the record and fetches it again when it is older than a few minutes. Software that is not Pletyvo answers `404`, which is how "only Pletyvo servers" is enforced: without a key record no conversation can be opened and nothing is ever sent.
- **Messages.** Sending records an outbox message in the same transaction. Its handler sends a `Create` whose object is a `ChatMessage` with `mediaType: application/vnd.pletyvo.e2ee-message+json` and, as `content`, the JSON `{ v, clientId, keyId, ciphertext, attachments }`, where `attachments` lists each file's id on the sending server and its size. It is addressed to the other person alone and delivered to their own inbox, never a shared one. The object's id is the message's permanent `uri`.
- **Receiving.** The inbox handler for `Create` hands a `ChatMessage` with that media type to the messages code. It checks that the activity's actor wrote the object and is on the object's server, that the addressee is a local person other servers can see, that the addressee has not blocked the sender, and that the conversation is not one the addressee declined. A first message from someone who is not a friend opens a request; later ones are kept only up to the request's cap, and none with files. Then it stores the row (a `uri` it already has is dropped), tells the person's tabs and sends the push. Anything else is ignored, as other unknown activities are. Nothing tells the sender's server about a block, a decline or a dropped message.
- **Accepting.** When a person accepts a request from someone on another server, their server sends an `Accept` naming the request's first message. The other server marks its copy accepted and tells the person's tabs. A message from the person who received the request means the same, and so does the catch-up's answer, which says whether the conversation is accepted. So a lost `Accept` heals too.
- **Files.** A file stays on the sender's server until someone asks for it. The receiving server keeps a row for each file a message announces. When a device asks for one that is not stored here yet, its server fetches it from the sender's server with a signed `GET`, which answers only the other member of the conversation, checks the size against what was announced and against the limit, stores its own copy and hands out its own link. The person's browser never contacts the other server or its storage. My call: between servers the file is asked for at the sender's own server with a signed request, not at a link the sender's server names, so a server never fetches an address another server chose. Deleting a message deletes its files on both servers.
- **Chat keys.** Each server answers a signed `GET` for a chat key envelope by key id, only to the other member of its conversation. When a message names a key the receiving server does not have, it stores the message anyway and fetches the envelope from the sender's server: at once, and again whenever a device asks for the conversation's keys while one is still missing. So a lost or late key heals itself. With an envelope, the receiving server also fetches its creator's key record of the version it was signed under, unless it has it, and keeps it for good.
- **Catch-up.** Each server answers a signed `GET` for the messages a local person sent to the actor who signs the request: oldest first, after a cursor, in pages, deleted ones included as such. It answers only the other member of that conversation. When a device opens a chat with someone on another server, its server asks for everything after its catch-up cursor, at most about once a minute per chat, and stores what it does not have, with the same checks as a pushed message. The cursor moves only through catch-up pages, never through pushes, because a push can arrive while an earlier one is still missing. So a message lost in delivery appears the next time the chat is opened, once both servers are up. After an unblock, or when a declined request is reopened, the server first moves its cursor to the end without storing anything, so what was sent meanwhile stays undelivered.
- **Deleting.** A `Delete` naming the message's `uri`, from its sender, removes the ciphertext on the other server too. A `Delete` lost in delivery is not healed by the catch-up, which only moves forward: a known limit of this version.
- **Order.** Messages of one conversation leave in the order they were sent (one outbox key per conversation). If a delivery fails and is retried, a later message may arrive first. The receiving server orders by arrival; the true send time is inside the encrypted payload.

### The `@pletyvo/e2ee` package

A new workspace package in `packages/e2ee`: TypeScript, ESM, no UI, no storage, no network. The same code runs in browsers and in Node.

Dependencies (my call): `@noble/post-quantum` (ML-KEM-768 + X25519, ML-DSA-65), `@noble/curves` (Ed25519), `@noble/hashes` (HKDF, SHA-256), and WebCrypto for AES-256-GCM. One vendor, no native code, no WebAssembly.

What it offers, as plain functions over bytes:

- make and format a recovery key, and read one back from text (with a typo check);
- make a root secret and derive the account keys; build and verify an account key record;
- seal the root secret with a recovery key, and open it;
- make and check a trust mark, and decide what a record is: trusted, first contact, or changed;
- make a chat key envelope for two members, and verify and open one; pick the key to send with;
- encrypt and decrypt a message payload, with the padding;
- encrypt and decrypt a file in chunks, for whole byte arrays and for streams;
- a safety code for two people (a short number both can compare to check nobody swapped a key);
- the exact sizes and media types as constants.

Every format carries a version (`v: 1`). Every signed or derived value uses a label that starts with `pletyvo/e2ee/v1/`. Signed bytes are built from length-prefixed fields in a fixed order, never from re-serialised JSON.

The backend uses the package only in tests. Its own size limits are checked against the package's constants by a test, so the backend's runtime carries no crypto code.

## Security: what this protects and what it doesn't

Protected:

- A leaked database or backup, a curious or compelled server operator who only reads data, another server, and anyone on the network see no message text, now or with a quantum computer later.
- A server cannot forge a message, change one, or move one to another chat or sender.
- A server cannot give a device a fake chat key for a person whose signing key the device already remembers.

Not protected, and the docs must say so plainly:

- **No forward secrecy.** A recovery key or an unlocked device, together with the stored ciphertext, opens that person's whole history and their future messages until they reset their keys.
- **The server delivers the app.** A web app's code comes from the server, so an operator who changes the code can steal keys. This design protects against operators who read data, not against operators who alter the app.
- **First contact is trusted.** The first time a person's devices see someone's signing key they have nothing to compare it with, so a server could hand over a fake one. The safety code lets two people check. A later change of key is detected on every device that gets the trust marks.
- **A server that hides trust marks.** A new device learns what earlier devices accepted from the trust marks its server returns. A server that hides them makes every known person a first contact again on that device, and could then hand over fake keys. Old chat keys signed by the real friend would fail to verify, so the attack shows, but nothing stops it outright. Comparing safety codes on the new device does.
- **Metadata.** Servers see who talks to whom, when, the padded size of each message, how many files it has and how big they are, and who blocked whom. Where files are on a public media address, the storage or CDN behind it sees who downloads which ciphertext, and anyone who gets hold of a link can download the ciphertext and see its size.
- **Nothing can be scanned.** The server cannot check a message or a file for spam, malware or illegal content, and an operator stores files they cannot inspect. Requests from strangers are held back by limits, not by reading them. Reporting to moderators, with the reporter's device handing over what it decrypted, is left for later.
- **Withholding.** A server can drop, delay or reorder messages.
- **The libraries.** `@noble/post-quantum` has no independent audit. Both the key agreement and the signatures are hybrids, so a flaw in the post-quantum half leaves the classical half standing.
- **A lost recovery key with no device left** means the history is gone. That is the price of the server not being able to read it.

## Tests

- **Package** (`packages/e2ee`, Vitest): round trips for every function; refusal of a wrong recovery key, a tampered record, envelope, wrap or ciphertext, a wrong sender, a wrong chat, an unknown version; fixed test vectors that pin every byte format.
- **Backend unit and database tests** beside the code, for the services and policies.
- **Backend e2e** (`apps/backend/test`), using the package for real crypto:
  - two friends on one server set up, exchange messages both ways, and each decrypts the other's;
  - the stored rows hold no plaintext;
  - lazy loading pages through a long chat in order;
  - a "new device" has only the recovery key, fetches the bundle and decrypts the whole history;
  - a reset, and the stale-version refusals; after the other person's reset, a new device still verifies and reads what was sent before it;
  - trust marks: a new device recognises a known person's record from the mark, a changed key is reported as changed, a forged mark is refused;
  - a person hidden from other servers: chats on their own server work, and nothing goes to or comes from another server;
  - requests: a stranger's first message opens one, friends skip it, the cap of 5 and "no files" hold, accepting (by the button, by answering, by becoming friends) lifts them, declining closes it for the asker without telling them, one push per request;
  - blocks: a blocked person can open nothing, send nothing and gets no key record, is not told, and unblocking restores things;
  - files: a file encrypted by the package is uploaded, sent in a message, fetched by the other person and decrypts to the same bytes; the stored object holds no plaintext, name or type; only the two people are given its link, and the link's random part is long enough not to be guessed; an unused upload is cleaned up; deleting the message deletes the file; the size and count limits hold;
  - not a participant, oversized and malformed bodies;
  - repeated client ids, deletion, read state and unread counts, live events and the push payload;
  - with the fake remote server of `test/support/remote-server.ts` acting as a second Pletyvo: key records are served to a signed actor and not to a blocked or unsigned one; an incoming `ChatMessage` is stored and decrypts; one from a stranger opens a request, and an `Accept` in each direction works; a file announced by an incoming message is fetched from the other server on first request and decrypts, and is served by this server only to the other member; a missing chat key is fetched; duplicates are dropped; a message that was never pushed arrives through the catch-up when the chat is opened, and the catch-up is served only to the other member; a `Delete` works; outgoing messages are delivered signed to the other person's own inbox; someone on software that is not Pletyvo cannot be messaged.
- The migrations run and revert on an empty database, and `docs/openapi.yaml` is regenerated.

## Docs

Update, in English and in Ukrainian where a Ukrainian page exists: `docs/guide/architecture.md` (the new modules and the package), `docs/guide/federation.md` (messages between servers; remove them from "Not built yet"), `docs/guide/database.md`, `apps/backend/docs/urls.md` (the new addresses), the READMEs (roadmap, configuration if any), and a short plain-language page on what the encryption does and does not protect, taken from "Security" above.

## Frontend TODO

This work adds `apps/frontend/TODO.md` with what the frontend still needs. Nothing in `apps/frontend/src` changes. The list:

- Read the Messages design from the design canvas (the link is in Serhii's hands) before building any screen.
- Routes `/messages` and `/messages/{id}`; the conversation list, the thread with lazy loading upwards, the composer, starting a chat from a profile or a friend, empty and error states, phone layout.
- Requests: their own list and badge, accept, decline and block; on the asker's side, "waiting" and the limit of 5 messages; the list of blocked people and unblocking.
- Files: picking, encrypting with `@pletyvo/e2ee` (in a worker for large ones), upload progress, a preview made on the device and sent as an encrypted thumbnail, downloading and decrypting, saving.
- Turning messages on: make keys with `@pletyvo/e2ee`, show the recovery key once, make sure it was saved.
- A new device: ask for the recovery key, open the bundle.
- Keeping the root secret on the device: IndexedDB, wrapped by a WebCrypto key that cannot be exported; removed on sign-out. One tab at a time writes it.
- Remembering each person's signing key through trust marks, warning when it changes, and a screen to compare safety codes.
- Changing the recovery key; resetting keys, with a clear warning that old messages are lost.
- "This person hasn't turned messages on yet" and "their server doesn't support messages".
- The live events from the stream, the real unread badge in place of `src/mocks/data.ts`, and the `message` push in `src/sw.ts`.
- Every string in English and Ukrainian.
- Open question for the design: whether keys are made silently at first use or behind an explicit "turn on messages" step.

## Left to the builder

- File and class layout of the two backend modules (keys and messages), following the existing module pattern, and where the federation pieces sit in `src/federation`.
- Exact table columns, indexes and constraint names; whether the remote key cache shares a table with local accounts.
- The exact addresses of the four signed `GET`s (key records, chat keys, catch-up, files), and whether they are Fedify object dispatchers or controllers that verify the signature with Fedify. They must be added to `InstanceUrls` and `urls.md`.
- How often a chat's catch-up may run, and its page size.
- Whether the live stream class stays in `src/notifications` or moves to a shared place.
- How the `message` push setting fits the existing notification settings.
- The text format of the recovery key, the padding buckets, the rate limit numbers, the cache age for remote key records.
- The file format's chunk size, whether the file limits are constants or environment variables, and whether an upload is multipart or a raw body.
- How a blocked conversation shows in the blocker's own lists.
- The byte layout of signed data and the test vectors.
- What happens to conversations when an account is disabled or removed, following how the rest of the app treats such accounts.

## Sources

- Messaging Layer Security in ActivityPub (SWICG draft): https://swicg.github.io/activitypub-e2ee/
- RFC 9420, The Messaging Layer Security Protocol: https://www.rfc-editor.org/rfc/rfc9420
- ML-KEM and Hybrid Cipher Suites for MLS: https://datatracker.ietf.org/doc/draft-ietf-mls-pq-ciphersuites/
- FIPS 203 (ML-KEM) and FIPS 204 (ML-DSA): https://csrc.nist.gov/pubs/fips/203/final , https://csrc.nist.gov/pubs/fips/204/final
- X-Wing hybrid KEM: https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/
- noble-post-quantum: https://github.com/paulmillr/noble-post-quantum
- ts-mls (considered for approach B): https://github.com/LukaJCB/ts-mls
- Emissary's MLS client (considered for approach B): https://github.com/EmissarySocial/conversations-mls
