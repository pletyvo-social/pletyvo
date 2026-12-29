# @pletyvo/e2ee

End-to-end encryption for Pletyvo's private messages, as plain functions over bytes. No UI, no storage, no network: the same code runs in a browser and in Node. The server never runs it; it only stores what these functions produce.

- Key agreement: ML-KEM-768 together with X25519.
- Signatures: Ed25519 together with ML-DSA-65. Both must verify.
- Everything else: HKDF-SHA-256 and AES-256-GCM (WebCrypto).

Every function throws an `E2eeError` whose `code` says what was refused.

## What it offers

| For | Functions |
| --- | --- |
| The recovery key | `generateRecoveryKey`, `formatRecoveryKey`, `parseRecoveryKey` |
| A person's keys | `generateRootSecret`, `deriveAccountKeys`, `buildAccountRecord`, `verifyAccountRecord`, `accountRecordToJson`, `accountRecordFromJson` |
| Keeping the root on the server | `sealRoot`, `openRoot` |
| Remembering other people's keys | `makeTrustMark`, `classifyRecord`, `safetyCode` |
| Chat keys | `createChatKey`, `openChatKey`, `pickSendKey`, `envelopeToJson`, `envelopeFromJson` |
| Messages | `encryptMessage`, `decryptMessage` |
| Group chats: keys | `createGroupKey`, `openGroupKey`, `pickGroupKey` |
| Group chats: messages | `encryptGroupMessage`, `decryptGroupMessage`, `encryptGroupReaction`, `decryptGroupReaction` |
| Group chats: name and people | `makeGroupId`, `isGroupIdOf`, `signGroupProfile`, `sealGroupProfile`, `openGroupProfile`, `sealInviteProfile`, `openInviteProfile`, `signGroupInvite`, `verifyGroupInvite`, `inviteSpent`, `signGroupDeparture`, `verifyGroupDeparture` |
| Files | `generateFileKey`, `encryptFile`, `decryptFile`, `encryptFileStream`, `decryptFileStream`, `encryptedFileSize` |
| Sizes and names | the constants in `src/constants.ts` |

## The order a client calls them in

**Turning messages on.** `generateRootSecret`, `deriveAccountKeys`, `buildAccountRecord` (key version 1). `generateRecoveryKey`, show `formatRecoveryKey` to the person once, `sealRoot`. Send the record and the sealed root to the server. Keep the root secret on the device.

**A new device.** Fetch the sealed root, `parseRecoveryKey` what the person types, `openRoot`, `deriveAccountKeys`.

**Looking someone up.** Fetch their account record and your trust marks about them. `accountRecordFromJson`, `verifyAccountRecord`, then `classifyRecord`:

- `trusted`: go on.
- `first_contact`: go on, and store `makeTrustMark` for the record.
- `changed`: warn, and go on only once the person accepts. Then store a new mark. `safetyCode` lets the two people compare keys.

**Sending.** Fetch the chat's envelopes. `openChatKey` each one, with its creator's record, which you checked as above. `pickSendKey` among those that opened. If it gives none, `createChatKey` for the two current records and store its envelope. Then `encryptMessage` with a new client id (a UUID), and send the ciphertext with the key id and the client id.

**Reading.** For each message row, `decryptMessage` with the chat key its key id names, the row's client id and its sender's actor URI. A message that decrypts and names the other person as sender was written by them.

**What a message says.** A payload is `text` (`TextPayload`: the text, the time sent, the files) or `retention` (`RetentionPayload`: a change of how long the chat keeps messages, `value` as `0`, `<n>m` or `<n>d`, which the server is also told in plain text beside it). A device shows a retention change as a line, and only when its `value` matches the server's for that message. A `type` this code doesn't know throws `unsupported_type`.

**Files.** `generateFileKey`, `encryptFile` (or `encryptFileStream` for a large one), upload, and name the attachment's id and the file key in the message's payload. To read one: download, then `decryptFile` (or `decryptFileStream`) with the key from the payload.

**Group chats.** The same mechanism for up to 100 people.

- The owner makes a group id with `makeGroupId`: a UUID that says who made it, so check `isGroupIdOf` before believing a server about who the owner is. Then `createGroupKey` with their own record alone, `signGroupProfile` and `sealGroupProfile`. To invite someone: look them up as above, `signGroupInvite`, `sealInviteProfile`.
- Before sending, check every member as above, and that the owner invited each of them: `verifyGroupInvite`, and not `inviteSpent`. `pickGroupKey` among the keys that opened. If it gives none, whoever sends makes the next key with `createGroupKey`, and carries the name over with `sealGroupProfile`.
- Every member holds the chat key, so each message and reaction is signed by its author, inside the encryption. `decryptGroupMessage` takes the author's record of the key version that the chat key names for them.
- Someone who goes signs `signGroupDeparture`; the owner signs it for someone they remove. The next message then goes under a new key.

`apps/backend/test/support/e2ee-device.ts` does all of this against the real API and is the reference client.

## What it does not protect

- No forward secrecy: a recovery key or an unlocked device, together with the stored ciphertext, opens that person's whole history.
- In a group, everyone who was a member when a message was written can open it, also after they leave. The next chat key is new.
- The first time a person's key is seen there is nothing to compare it with; the safety code is the check.
- The server sees who talks to whom, when, and roughly how much. It delivers the app's code, too.

The full list is in [the guide](../../docs/guide/encrypted-messages.md). `@noble/post-quantum` has no independent audit; both the key agreement and the signatures are hybrids, so a flaw in the post-quantum half leaves the classical half standing.

## Working on it

```sh
pnpm --filter @pletyvo/e2ee test
pnpm --filter @pletyvo/e2ee typecheck
pnpm --filter @pletyvo/e2ee lint
```

`src/vectors.json` pins the byte formats. A stored vector is never regenerated: a test that stops matching one means the format changed, and messages already stored would no longer open. A new format gets a new version (`v`) and new labels, and the old one stays readable.
