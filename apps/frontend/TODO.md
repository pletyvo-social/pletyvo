# Frontend TODO: private messages

The backend for end-to-end encrypted private messages, the encryption (`packages/e2ee`) and the screens are built: `src/lib/e2ee/`, `src/lib/messages/`, `src/pages/messages/`. Every item below is done; a note under an item says where the app does it a particular way.

Before you start:

- **The design.** Read the Messages design on the design canvas before building any screen.
- **The contract.** `apps/backend/docs/openapi.yaml` has every route below with its bodies and error codes. All routes are under `/api/v1` and need a signed-in person. Bytes travel as base64url strings (`toBase64Url`, `fromBase64Url` in the package).
- **The reference client.** `apps/backend/test/support/e2ee-device.ts` does everything below against the real API with the real package: setup, a new device, looking someone up, trust marks, chat keys, sending, reading, files, a reset. Follow it call by call. Where it only notes something a person must see (a changed key), the app must show it.
- **The package.** `@pletyvo/e2ee` (`packages/e2ee/README.md`) has the functions and the order to call them in. Add it to `apps/frontend/package.json` as `workspace:*`. It throws `E2eeError` with a `code`.
- **What it protects.** `docs/guide/encrypted-messages.md`. The app's texts must not promise more than that page does.

## Rules that hold everywhere

- The server is the party the device does not trust. Verify every key record (`verifyAccountRecord`), classify it against the trust marks (`classifyRecord`), and open every chat key with its creator's record before using it. Never show text that did not decrypt.
- The root secret, the recovery key, chat keys, file keys and plain text never go to the server, to logs, to error reports or into a URL.
- Every string in English and Ukrainian.
- Check each new screen at 390px wide.

## Turning messages on

- [x] `GET /e2ee/account` always answers 200: `{ actor, record, recovery }`, with `record` and `recovery` `null` before setup. `actor` is the person's own actor URI: the record is signed over it, and every message is bound to it.
- [x] Setup: `generateRootSecret`, `deriveAccountKeys`, `buildAccountRecord` (key version 1), `generateRecoveryKey`, `sealRoot`, then `PUT /e2ee/account` with `{ record, recovery, replacesKeyVersion: null }`.
- [x] Show the recovery key (`formatRecoveryKey`) once, and make sure it was saved (ask for part of it back) before messages can be used.
- [x] Open question for the design: are keys made silently at first use, or behind an explicit "turn on messages" step?
  Decided: an explicit step. The Messages page says what encryption protects, then makes the keys on "Turn on messages". A recovery key never confirmed is replaced by a new one on the next load.
- [x] `409 E2EE_SETUP_REQUIRED` from any conversation route means this person has not done the setup: lead them to it.

## Keeping the root secret on the device

- [x] Store it in IndexedDB, wrapped by a WebCrypto key that cannot be exported. Remove it on sign-out.
- [x] One tab at a time writes it (setup and reset in two tabs must not both win; the server also refuses the second with `409 E2EE_KEY_VERSION_STALE`).

## A new device

- [x] `record` is there but the device has no root secret: ask for the recovery key (`parseRecoveryKey` reads it whatever the case, spaces and dashes), `openRoot` with the `recovery` salt and bundle, `deriveAccountKeys`.
- [x] Check that the keys just derived are the ones in `record` (as `Device.recover()` does) before trusting either.
- [x] `E2eeError` `recovery_key_invalid`: what was typed is no recovery key (a typo: its check characters catch it before anything is asked of the server). `recovery_key_wrong`: it is one, but not this account's. Say which, and offer the reset below as the last way on.

## Changing the recovery key, and starting over

- [x] Change: `generateRecoveryKey`, `sealRoot` again, `PUT /e2ee/account/recovery` with `{ keyVersion, salt, bundle }`. Show the new key once. Keys stay the same.
- [x] Reset: a new root secret, key version + 1, `PUT /e2ee/account` with `replacesKeyVersion` set to the current version. Warn clearly first: messages sent to this person before the reset can never be read by them again, and the people they talk to will see a warning that their keys changed.

## Other people's keys

- [x] `GET /e2ee/keys/{handle}` answers `{ record, marks }`: the person's current record and this person's trust marks about them.
- [x] `classifyRecord`: `trusted` goes on. `first_contact` goes on and writes a mark (`makeTrustMark`, `PUT /e2ee/trust/{handle}`). `changed` stops: warn that this person's keys changed, and go on only when the user accepts, which writes a new mark.
- [x] A screen where two people compare safety codes (`safetyCode`), from a chat's menu.
- [x] Read the other person's record every time a chat is opened, not only when the chat is new: this is how a device notices that someone on another server started over.
- [x] `404 E2EE_NOT_AVAILABLE`: "this person hasn't turned messages on yet", or, for someone on another server, "their server doesn't support messages". `404 PROFILE_NOT_FOUND`: nobody there, or they blocked this person (the two look the same on purpose). `502 SERVER_UNREACHABLE`: their server didn't answer, try later.
- [x] `422 MESSAGES_PROFILE_NOT_FEDERATED`: the person's own profile is hidden from other servers, so they cannot write to people elsewhere. Explain it and link to the privacy setting.

## The list and the thread

- [x] Routes `/messages` and `/messages/{id}`; the conversation list, the thread, the composer, empty and error states, the phone layout.
- [x] `GET /conversations?list=chats` and `?list=requests`, paged by `cursor`. Each item: `with` (the other person), `state` (`accepted`, `request_received`, `request_sent`, `declined`), `blockedByMe`, `lastMessageId`, `lastMessageAt`, `unreadCount`. A conversation with no message the person sees is in no list.
- [x] `GET /conversations/{id}` for a link or a push that opens a conversation by id.
- [x] Starting a chat from a profile or a friend: `POST /conversations` with `{ handle }`. It answers the conversation, new or not.
- [x] Reading: `GET /conversations/{id}/messages` (newest first; `before` to load upwards, `after` for what a device missed), **then** `GET /conversations/{id}/keys`. In that order: a page may bring messages under a key that was not here a moment ago.
- [x] `GET …/keys` answers `{ items, marks, missingKeyIds }`. Each item is an envelope with its creator's record of the version it was signed under: classify that record, then `openChatKey`. Keep opened chat keys in memory by key id.
- [x] While `missingKeyIds` lists any, the messages under them can't be read yet: show "waiting for the key", and ask for the keys again later and on a `chat_key` event.
- [x] `decryptMessage` with the chat key the row names, its `clientId` and its `senderUri`. A row with no `ciphertext` is a deleted message. One that does not decrypt is shown as unreadable, never as text.
- [x] With a person on another server, `GET …/messages` without `before` and `GET …/keys` may take up to 5 seconds (the server asks theirs for what it missed). Show the chat from what is cached meanwhile.
  Cached in memory for the session: nothing decrypted is written to disk.
- [x] While a chat with a person on another server is open, ask `GET …/messages?after={newest id}` about once a minute, and when the tab becomes visible again. After their server could not reach this one (five failed deliveries), it holds everything for it for 30 minutes, so no `message` event comes; asking is what brings those messages (the server looks for what it missed at most once a minute).
- [x] `POST /conversations/{id}/read` with `{ upTo }`; `GET /conversations/unread-count` answers `{ messages, requests }` for the two badges. Replace the mock badge.
  The nav badge counts unread messages; requests have their own badge on their tab, as in the design.

## Sending

- [x] `pickSendKey` among the opened chat keys. None fits (a new chat, or someone started over): `createChatKey` for the two current records, `POST /conversations/{id}/keys` with `{ envelope }`.
- [x] `encryptMessage` with a new `clientId` (a UUID) and a `TextPayload` (`{ v: 1, type: 'text', text, sentAt, attachments }`), then `POST /conversations/{id}/messages` with `{ clientId, keyId, ciphertext, attachmentIds }`.
- [x] Both `201` and `200` are success, on keys and on messages: `200` means the server had it already (a retry). Retry a failed send with the same `clientId`.
- [x] `409 E2EE_KEY_VERSION_STALE` on either: someone's keys changed. Read the other person's record again (warning if it `changed`), make a new chat key, encrypt again under it with the same `clientId`, send again. `Device.send()` shows the loop.
- [x] `DELETE /conversations/{id}/messages/{messageId}`: the sender deletes for both people.
- [x] `429`: sending, opening conversations, uploads and key lookups are rate limited. Say "slow down", don't retry in a loop.

## Requests and blocks

- [x] The requests list with its own badge; accept (`POST /conversations/{id}/accept`), decline (`POST …/decline`), and block.
- [x] A `request_received` conversation can have no messages (what was sent while the person blocked the sender is never shown). Don't render it as broken.
- [x] On the asker's side: "waiting for an answer", at most 5 messages and no files until accepted. `403 CHAT_REQUEST_LIMIT` and `403 CHAT_REQUEST_NO_FILES` explain the two limits. A declined request looks the same as a waiting one to the asker: they are never told.
- [x] Answering a request by writing back accepts it.
- [x] `GET /blocks`, `PUT /blocks/{handle}`, `DELETE /blocks/{handle}`: the list of blocked people, blocking and unblocking. `403 MESSAGES_BLOCKED_BY_YOU`: "you blocked this person, unblock them to write". A blocked chat stays in the blocker's list with `blockedByMe: true`.

## Files

- [x] Pick, then encrypt on the device: `generateFileKey`, `encryptFile`, or `encryptFileStream` in a worker for a large one. At most 25 MiB a file (`MAX_FILE_BYTES`) and 10 a message; check before encrypting.
- [x] `POST /conversations/{id}/attachments` (multipart, field `file`) with upload progress. It answers the attachment's id. `413 ATTACHMENT_TOO_LARGE`.
- [x] Name the file in the payload's `attachments`: `{ id, key, name, type, size }`. Send its id in `attachmentIds`. The name, type and key exist only inside the ciphertext.
- [x] A preview is made on the device and sent as one more encrypted attachment (a small thumbnail).
  The payload keeps only `id, key, name, type, size` of a ref (`encryptMessage` drops other fields), so a preview names its picture in its media type: `image/jpeg; pletyvo-preview-of=<ref id>` (`src/lib/messages/files.ts`). Another app shows it as one more JPEG.
- [x] A message row lists `attachments` as `{ id, ref, size }`: `ref` is the id the payload names, `id` is what to ask this server for.
- [x] Download: `GET /conversations/{id}/attachments/{attachmentId}` answers `{ url, size }`. Fetch the URL (it may be on another origin: the media address), `decryptFile` or `decryptFileStream` with the key from the payload, then show or save.
- [x] `502 ATTACHMENT_UNAVAILABLE`: the file is still on the other person's server, which didn't hand it over. "Try again later", with a retry.

## Live events and push

- [x] The stream the app already holds (`GET /notifications/stream`) now also sends `message` and `message_deleted` (`conversationId`, `messageId`), `chat_key` (`conversationId`, `keyId`), `chat_request` and `chat_accepted` (`conversationId`), and `messages_read` (`conversationId`, `upTo`: another tab read it). An event names ids only: fetch what it points at.
- [x] `src/sw.ts`: the new push type `message`. Its `id` is a conversation id, not a notification id, and its `url` is `/messages/{id}`. The title is the sender's name and the body a fixed line: a push never has text. Don't show one for the chat that is open and visible.
  A push must show something (`userVisibleOnly`), so for the chat in view it is shown silently and closed at once.
- [x] The app badge counts unread notifications plus unread messages (`unread` in the push).
- [x] Notification settings: `message` in `mutedTypes` turns message pushes off.

## Error codes the screens must explain

| Code | Status | Say |
| --- | --- | --- |
| `E2EE_SETUP_REQUIRED` | 409 | Turn messages on first. |
| `E2EE_NOT_AVAILABLE` | 404 | This person hasn't turned messages on, or their server doesn't support them. |
| `E2EE_KEY_VERSION_STALE` | 409 | Not shown: refresh the keys and try again (see Sending). On setup: another device set up first, reload. |
| `MESSAGES_PROFILE_NOT_FEDERATED` | 422 | Your profile is hidden from other servers, so you can't write to people there. |
| `CHAT_REQUEST_LIMIT` | 403 | Wait for an answer: 5 messages at most before they accept. |
| `CHAT_REQUEST_NO_FILES` | 403 | Files can be sent once they accept. |
| `MESSAGES_BLOCKED_BY_YOU` | 403 | You blocked this person. |
| `ATTACHMENT_UNAVAILABLE` | 502 | The file can't be fetched from the other server right now. |
| `ATTACHMENT_TOO_LARGE` | 413 | Up to 25 MB. |
| `SERVER_UNREACHABLE` | 502 | Their server didn't answer. |

The backend's `message` for each is already translated; `ApiError` carries the `errorCode`.
