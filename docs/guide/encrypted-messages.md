# Encrypted messages

Private messages are end-to-end encrypted, between two people and in [group chats](#group-chats). A message is encrypted on the sender's device and decrypted on the reader's. The server stores and passes on bytes it cannot read.

This page says in plain words what that protects, what it does not, and what a recovery key is. It is for people who use Pletyvo and for people who run a server.

::: info In the web app
Messages are turned on from the Messages page, which then shows the recovery key once and asks for part of it back. The browser keeps the root secret in its own storage (IndexedDB), encrypted under a key the page cannot export; signing out removes it from that browser.
:::

## How it works, briefly

- **Your keys.** When you turn messages on, your device makes a *root secret*: 32 random bytes. Your signing key and your encryption key are derived from it. Their public halves go to your server as your *key record*. The root secret never leaves a device unencrypted.
- **Post-quantum and classical together.** Keys are agreed with ML-KEM-768 and X25519, and signed with Ed25519 and ML-DSA-65. Each pair is a hybrid: it holds as long as either half does. So messages someone records today stay closed to them when they get a quantum computer later.
- **One key per chat.** Each conversation has a random 256-bit *chat key*. Whoever starts the chat makes it, wraps it to both people's encryption keys and signs it (in a group, [everyone's](#group-chats)). Each message is one AES-256-GCM ciphertext under that key, padded so its length says little about the text.
- **Files** are encrypted on the device, each under a random key of its own. That key travels inside the encrypted message. The server stores the ciphertext under a random path, with no name and no type.
- **Videos** can't be made smaller by a server that can't see them, so your device does it before it encrypts them, and takes out where they were recorded. One your browser can't make smaller goes as it is, up to 25 MiB, with everything the file says. A round *video message*, up to 60 seconds, is recorded in the chat. It isn't saved on your device, and nobody has it until you send it. The dot on one you haven't played yet is known only to your browser: neither the server nor the sender is told that you played it.
- **Other servers.** You can write to people on other Pletyvo servers. Their server holds the same ciphertext yours does. Other fediverse software (Mastodon and the like) cannot take part: nothing is ever sent to it, encrypted or not.
- **Messages are deleted after a while.** Each chat deletes its messages for good, with their files, a set time after they were stored: 90 days unless the server says otherwise. Each server counts from when it stored its copy, so the other person's copy goes a little later, by however long it took to arrive. Either of you can change it, from 10 minutes to 10 years, or turn it off. The change shows in the chat as a line for both of you, and applies to the messages after it. Chats from before this existed keep their messages until one of you changes it. If the other person has blocked you, your change reaches nobody and changes nothing: your line shows, but the chat keeps its value.
- **Who can write to you.** A chat between friends opens at once. Anyone else's first message is a *request*: at most 5 messages and no files until you accept. You can decline a request or block the person. They are not told.

## Group chats

A group chat is encrypted like a chat between two, with one chat key for everyone in it. It holds at most 100 people, counting those invited.

- **Who is in it.** Whoever makes the group owns it. Only the owner invites and removes people and changes the name and the picture, and their device signs each invitation. Anyone who has turned messages on can be invited, a friend or not, on this server or on another Pletyvo server. Nobody is in a group until they join. If the person has blocked the owner, they are shown nothing, and the owner isn't told.
- **A new key whenever the people in it change.** The chat key is wrapped to each person's encryption key, and signed together with the list of who is in the group. After someone joins, leaves or is removed, the next message goes under a new key that only the people now in the group get, and the server takes no more messages under the old one. So people who left can't read what is written later. People who join see what is written after they joined.
- **Who wrote what.** Everyone in the group has the same chat key, so each message and each reaction is also signed by its author, inside the encryption. Neither a server nor someone else in the group can write in your name.
- **The name and the picture** are encrypted too, and signed by the owner. An invitation carries them for the invited person. The picture of a group someone who isn't your friend invites you to is shown once you join.
- **When someone's keys change,** your devices warn you and send nothing to the group until you accept the new keys. A server that adds a person the owner didn't invite is noticed the same way: devices name the person and send nothing.
- **The recovery key** opens your groups on a new device too, with what was written since you joined. Starting over with new keys takes you out of the groups you are in, and their owners can invite you again. A group you own goes on, and its people are asked to accept your new keys.
- **Notifications** can be turned off for one group. It then sends no pushes and isn't counted on Messages.
- **Messages are deleted** after the time the group's server keeps them in new chats, 90 days unless it says otherwise. It can't be changed for one group yet.
- **People on other servers.** A group is kept on its owner's server. While that server isn't answering, nothing can be written or read there. Leaving works all the same: your server tells the other one later.

What is said below under "What is not protected" holds for groups. Two things come on top. A server can hide from a device that someone was removed, until that device sees a newer key. And whoever leaves or is removed keeps what their devices have already received.

## What is protected

- **The text, the files and the reactions.** A leaked database or backup, a server operator who reads the data (out of curiosity or under an order), another server, and anyone on the network see no message text, no file content and no emoji anyone reacted with. That holds now, and against a quantum computer later.
- **Who wrote what.** A server cannot forge a message, change one, or move one to another chat or another sender. Your device refuses it.
- **The keys of people you know.** Once your devices have seen someone's signing key, a server cannot hand them a fake chat key in that person's name.

## What is not protected

Nine things, said plainly.

1. **No forward secrecy.** Your recovery key, or an unlocked device of yours, together with the stored ciphertext, opens your whole history and your future messages, until you start over with new keys.
2. **The server delivers the app.** The web app's code comes from the server. An operator who changes that code can steal keys. The encryption protects you from an operator who reads data, not from one who alters the app.
3. **First contact is trusted.** The first time your devices see someone's signing key they have nothing to compare it with, so a server could hand over a fake one. The *safety code* lets the two of you compare keys over another channel. A later change of key is noticed and you are warned.
4. **A server that hides what you accepted.** A new device learns which keys your earlier devices accepted from *trust marks* stored on your server. The server cannot forge a mark, but it can hide them. Then every person you know looks like a first contact on that device, and the server could hand over fake keys. Old chat keys signed by the real person would then fail to verify, so the attack shows, but nothing stops it outright. Comparing safety codes on the new device does.
5. **Metadata.** Servers see who talks to whom and when, the padded size of each message, how many files it has and how big they are, who reacted to which message and when (not with what), and who blocked whom. The servers of the people in a group chat see who is in it, but not its name or picture. Where files are served from a public media address, the storage or CDN behind it sees who downloads which ciphertext, and anyone who gets hold of a link can download that ciphertext and see its size. The services that bring notifications to your devices see [when one comes](#notifications).
6. **Nothing can be scanned.** The server cannot check a message or a file for spam, malware or illegal content. Requests from strangers are held back by limits, not by reading them. Reporting a message to moderators is not built yet.
7. **Withholding.** A server can drop, delay or reorder messages.
8. **The libraries.** The post-quantum code (`@noble/post-quantum`) has had no independent audit. Because both the key agreement and the signatures are hybrids, a flaw in the post-quantum half leaves the classical half standing.
9. **A lost recovery key with no device left** means your history is gone for you. That is the price of the server not being able to read it.

## The recovery key

When you turn messages on, your device also makes a **recovery key**: 32 random bytes, shown once as 56 letters and digits in 14 groups of four. You do not choose it, so it cannot be guessed. Save it somewhere safe that is not this device: a password manager, or paper.

Your device encrypts the root secret under the recovery key and stores the result on your server. The server cannot open it.

- **A new device** asks for the recovery key, opens the root secret with it, and can then read every chat.
- **Changing the recovery key** seals the same root secret under a new key. Your keys stay the same, and nobody you talk to notices. If the old recovery key may have leaked, start over with new keys instead: someone who kept a copy of the old sealed secret could still open it.
- **Losing it while a device is still signed in** costs nothing: make a new one there.
- **Losing it with no device left** leaves one way on: **starting over** with new keys. Messages sent to you before that stay unreadable to you for good. The people you talk to still have their copies, and their devices warn them that your keys changed.

## Notifications

With notifications turned on, your server also writes to those of your devices where the app is closed. A notification says who wrote, never what. It passes through others on its way, so the server encrypts it for that one device:

- **In a browser,** it comes through the push service of the browser's maker: Google, Mozilla, Apple or Microsoft.
- **In the Android app,** it comes through Google.
- **In the iPhone app,** it comes through a small *push relay*, run by the people who publish the app, and then through Apple. Apple takes an app's notifications only from its publisher.

None of them can read who a notification is from or what it says. They do see that your server sent something to your device, when, how large it was, whether it is urgent (a message or a friend request is), and which ones belong together, such as those of one chat. They aren't told which chat that is, or that someone else got a notification of the same one. The relay keeps none of this, not even a list of phones.

While notifications are off, nothing goes through them.

## For people who run a server

- **What you store.** Key records (public keys, and each person's root secret sealed under their recovery key), chat keys wrapped to people's keys, message ciphertext, and encrypted files under `e2ee/` in your media storage. None of it can be opened on the server. The tables are described in [Database schema](./database#encrypted-messages).
- **What you can see.** The metadata listed above. Logs carry ids only, never text, keys, sizes or addresses of people on other servers.
- **What you cannot do.** Read, search or scan messages and files, or restore someone's history after they lose their recovery key. Tell your people so before they need it.
- **Backups** hold ciphertext only. A backup is still worth protecting: it shows who talked to whom.
- **Storage.** A file is at most 25 MiB, a message carries at most 10. Uploads that no message used are deleted after a day. A job deletes messages whose time is up every minute, row and files. A file the storage fails to delete is logged and left behind; backups keep their copy until they go themselves. A file from a person on another server is copied to your storage the first time one of your people opens it.
- **Group chats** are kept whole on the server of the person who made them, also what people on other servers wrote and sent there. Of a group kept elsewhere, your server has one row for each of your people in it, and a copy of each file they open, for a day.
- **A public media address** (`MEDIA_PUBLIC_URL`) also serves the encrypted files. It must allow cross-origin `GET` from your app's address: see [Media storage](/self-hosting/media-storage#encrypted-files-of-messages).
- **One setting.** `DEFAULT_MESSAGE_RETENTION` is how long a new chat keeps its messages: `90d` unless you set it, `0` to keep them. People change it per chat; changing the setting changes no chat that exists. Push notifications for messages use the same VAPID keys as the others and say who wrote, never what.

How the servers pass messages to each other is in [How two servers talk](./federation#private-messages).

## Stickers

An encrypted `sticker` message contains a sticker ID and caption. The browser loads the image separately from `/api/v1/stickers/{id}/image` on the sender’s server. That server can see which image was requested, when and from which IP address, including the recipient’s IP address. Recent stickers stay on the device.

## Reactions

Either of you can react to a message with one emoji: tap the message, then pick one of the six in its menu, or open every emoji from the chevron. Another emoji replaces yours; tapping your own under the message takes it back. Reactions are possible once both of you took up the chat, and not while you have blocked the other person. If they blocked you, your reaction shows to you and reaches nobody, as a message would.

- **What is encrypted.** The emoji, on the device, under the chat key in use at that moment (which may be newer than the message's). The ciphertext is always 284 bytes, whatever the emoji. Its key is derived for that message, by its sender and its client id, and for whoever reacts.
- **What the server sees.** That a person reacted to a message, and when; that they changed it or took it back. Never which emoji.
- **What it can do with one.** Delete it, or hand back an earlier reaction of the same person to the same message. It cannot read one, forge one, or move one to another message or another person: devices refuse it.
- **Quiet.** A reaction counts as nothing unread and is pushed to nobody. An open chat shows it at once.
- **Other servers.** A reaction to someone on another Pletyvo server goes to their server as it is stored (see [How two servers talk](./federation#reactions)). One lost on the way is not sent again later.
- **In a group chat** everyone in it sees who reacted with what. The ciphertext is always 3657 bytes there, because it also holds the signature of who reacted.

