# 3. A relay for the iPhone app's notifications

- Status: accepted
- Date: 30 December 2026

## Context

Anyone can run a Pletyvo server, and the phone app works with all of them. With the app closed, a notification can reach the phone only through the maker of its system.

The push services of browsers, and Google's on Android, take encrypted pushes from any server that signs them ([Web Push](https://www.rfc-editor.org/rfc/rfc8030)). So a server needs no account with anyone. Apple does this only for Safari. It takes an app's notifications from the app's publisher alone, who proves it with a key, and that one key writes to every phone with the app.

Whatever we chose, nobody on the way may read a notification, and no list of who has the app should appear anywhere.

## Decision

1. The app's publisher runs a small service, the push relay (`apps/push-relay`), at `push.pletyvo.social`. Only the relay has Apple's key. Every server uses it unless `PUSH_RELAY_URL` names another one.
2. Servers send the relay the same Web Push as they send browsers, encrypted for one phone. The app decrypts it on the phone.
3. The relay has no database. The address it gives a phone holds Apple's token for that phone and the server's public push key, both sealed under the relay's own key.
4. An address is for one server: the relay takes a push only when that server signed it.

How it works step by step is in [Push notifications](../guide/architecture.md#push-notifications).

## Options considered

### Who writes to Apple

| Option | For | Against |
| --- | --- | --- |
| Every server, with a copy of Apple's key | Nothing in between. | The key would be in the hands of everyone who runs a server, and each could write to every phone. One who misuses it would cost everyone the key. |
| Every server, with an app of its own | Nobody depends on us. | A developer account, a review and a build for each server, and another app to install for each of its people. |
| A company's service, such as Firebase or OneSignal | Nothing to run. | The company learns who gets notifications and when, and the app depends on an account there. |
| Nobody: no notifications on the iPhone | Nothing to build. | People miss messages until they open the app. |
| **A relay of the publisher's** | One key in one place, and it works for every server. What it passes on stays encrypted. | One service for everyone: while it is down, iPhones stay silent. |

### What the relay knows of phones

| Option | For | Against |
| --- | --- | --- |
| A table of phones | The relay could take back a single address. | A list of every phone and its server, to guard and to back up. |
| **Everything is in the address** | Nothing to leak, nothing to back up, and a restart loses nothing. | A change of the relay's key ends all addresses at once. |

## Consequences

- iPhones depend on one service. When it doesn't answer, servers try again for about 16 minutes and then give a push up. In the app itself nothing is lost.
- The relay sees which server sends to which phone, when, and how large the push is. It keeps none of it, and it can't see who a notification is about or what it says.
- A push can be at most 2,982 bytes when encrypted, because Apple takes 4,096 with everything around it.
- If the relay's key is lost or changed, phones get nothing until their app is opened again.
- Whoever publishes an app of their own runs a relay of their own.
- Notifications on real iPhones need the publisher's developer account at Apple.
