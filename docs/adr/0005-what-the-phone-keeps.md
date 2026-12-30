# 5. What the phone keeps

- Status: accepted
- Date: 30 December 2026

## Context

The web app keeps three kinds of things in the browser: its sign-in in an HttpOnly cookie, the root key of a person's encrypted messages in IndexedDB under a key that no script can read out, and small settings in `localStorage`. The text of private messages is only ever in memory.

A phone has none of these places. It has others, and some habits of its own:

- **It can lie in someone else's hands.** Whoever gets a phone, or a backup of it, should find no private messages and no way into the account.
- **It closes apps.** The system ends an app in the background whenever it needs the room, and a person who left to read a code in their mail expects to come back to the same step.
- **An iPhone remembers.** What an app put into the keychain stays there when the app is deleted, and is there again when it is installed next, perhaps by somebody else.
- **Some things need a file.** The players for videos, and the viewers and the share sheet for documents, read only from disk.

## Decision

1. **Secrets** are in SecureStore: the keychain on an iPhone, the Keystore on Android. There are three: the sign-in, the keys of messages and the keys of notifications. They can be read on this phone only, from the first time it is unlocked after a start.
2. **Settings** are in a small SQLite store that Expo brings: the server, the language, the colour scheme, the emoji used last. The app reads them at once as it starts, before it draws anything. A sign-up that waits for its code is among them, for an hour.
3. **What the server sent** isn't kept. Each start reads it again, as opening the web app does.
4. **Private messages and drafts** are never written to disk, sealed or not.
5. A decrypted video or document is written to the app's cache folder, because it has to be. It is deleted when its chat closes, when the person signs out, and when the app starts.
6. A sign-in is kept together with the address of its server. Its token goes to no other.
7. At its first start after an install, the app forgets all secrets that it finds.

## Options considered

### Where settings go

| Option | For | Against |
| --- | --- | --- |
| **SQLite, as a store of keys and values** | It comes with Expo. It can be read without waiting. | Somewhat slower than MMKV: about a quarter of a millisecond for each read, of a handful at the start. |
| MMKV | The fastest. It can seal its file. | One more native library to keep up. The key of a sealed file would have to be in SecureStore, so nothing is won for secrets. |
| AsyncStorage | The best known. | It answers later, so the app would start in the wrong colours or language and then change. |

### Whether messages stay on the phone

| Option | For | Against |
| --- | --- | --- |
| A database sealed under a key in SecureStore | Chats open at once, also without a network. The phone could search in them. | Years of messages would lie on every phone, and the key beside them. A mistake there shows everything. The web app has no such thing, so what "deleted after 90 days" means would differ between the two. |
| **In memory only** | A phone that is found, copied or backed up holds no messages. Both apps keep the same promises. | A chat is read and decrypted again after each start, and nothing can be read without a network. |

## Consequences

- Without a network the app starts, and then says that it can't reach the server.
- A new phone needs a new sign-in and the recovery key, since no backup brings the keys along.
- Somebody who deletes the app and installs it again has to sign in again. So does the phone's next owner, who would otherwise be signed in as the one before.
- A crash can leave a decrypted video in the cache folder until the app starts again. The system's own encryption covers it while the phone is locked.
- The three secrets are named in one place (`src/device/secrets.ts`), so that all of them can be forgotten. A new one has to be added there.
