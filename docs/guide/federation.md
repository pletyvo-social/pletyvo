# How two servers talk

Alice has an account on server A, and Bob on server B. This page shows, in plain words, what the two servers say to each other when Alice and Bob become friends, write posts, like and comment.

The servers speak [ActivityPub](https://www.w3.org/TR/activitypub/), the language of the fediverse. Every message is a small JSON document called an *activity*, such as `Follow` or `Like`. A server sends it with an HTTP `POST` to the other person's *inbox*.

## The whole story

```mermaid
sequenceDiagram
  actor Alice
  participant A as Server A
  participant B as Server B
  actor Bob

  Note over Alice,Bob: 1. Finding Bob
  Alice->>A: search @bob@b.example
  A->>B: WebFinger: who is bob?
  B-->>A: Bob's profile and public key

  Note over Alice,Bob: 2. Becoming friends
  Alice->>A: add Bob as a friend
  A->>B: Follow (friend request)
  B->>Bob: notification: a friend request
  Bob->>B: accept
  B->>A: Accept (of Alice's Follow)
  B->>A: Follow (Bob follows back)
  A->>B: Accept
  A->>Alice: notification: you are friends

  Note over Alice,Bob: 3. Posts
  Alice->>A: write a post
  A->>B: Create (the post)
  B->>Bob: the post shows in the feed
  Alice->>A: edit or delete it
  A->>B: Update or Delete

  Note over Alice,Bob: 4. Likes and comments
  Bob->>B: like the post
  B->>A: Like
  Bob->>B: comment on the post
  B->>A: Create (a reply to the post)
  A->>Alice: notifications

  Note over Alice,Bob: 5. Ending the friendship
  Alice->>A: unfriend Bob
  A->>B: Undo (her Follow) and Reject (his)
  B->>B: deletes Alice's friends-only posts
```

## Step by step

1. **Finding Bob.** Alice types Bob's full address, `@bob@b.example`. Server A asks server B through WebFinger where Bob's profile is, then reads it. The profile holds Bob's public key. A keeps a copy of Bob in its own database, with his bio and a copy of his avatar, so the rest of the code treats him like anyone else.
2. **Becoming friends.** A friend request is a `Follow`. Bob gets a notification and answers it in the app, the same way as a request from someone on his own server. Friends are two people who follow each other, so when Bob accepts, server B sends an `Accept` and then Bob's own `Follow` back. Declining sends a `Reject`; taking a request back sends an `Undo`. A few seconds after they become friends, B asks A for the newest 20 posts on Alice's wall in Bob's name (as when he [opens her page](#profiles-across-pletyvo-servers)), so his feed shows them. It asks once more ten minutes later, in case A didn't know of the friendship yet. Only Pletyvo servers answer that; from other software his feed starts with what comes next.
3. **Posts.** When Alice writes a post, server A sends a `Create` to the servers of her friends and followers. Server B stores a copy, and it appears in Bob's feed. Edits go as `Update`, deletions as `Delete`. The pictures and stickers of a post or comment from another Pletyvo server are copied to B in the background. Until they are there, and always for posts of other software, the text ends with a link to the original instead. A post someone else wrote on Alice's wall goes to the servers of Alice's friends and followers too, and B shows it on her wall, as A does.
   When Alice shares a public post of someone on A, B reads that post from A and shows it inside the share. A then tells B of its edits and deletion too. Only Pletyvo servers do that, so from other software, or when the post is on a third server, a shared post that B doesn't have shows as a link.
4. **Likes and comments.** Bob's like goes to server A as a `Like`, and taking it back as an `Undo`. A comment is a post that replies to Alice's post. It goes to the post's own server, which tells Alice and keeps the comment under her post. When Bob's comment is deleted on A, by Alice for example, A sends a `Remove` of it from her post to Bob's server, signed by the post's author, and B deletes its copy. B takes that only from the author of the post the comment is under. On a group's wall the group signs the `Remove`: B reads those comments from A, but keeps what it told Bob about his own.
5. **Ending the friendship.** Unfriending ends both follows. Server B then deletes its copies of Alice's friends-only posts, unless someone else there is still her friend.

## Who may see what

- **Public posts** of people whose profile is open to everyone go to every server where someone follows the author. One delivery per server is enough (the server's *shared inbox*).
- **Friends-only posts** leave the server only when the author wrote them on their own wall. They go only to the friends' own inboxes, one by one. Friends-only posts on someone else's wall stay on their server. If another server asks for such a post, it gets `404 Not Found` unless the request is signed by one of the author's friends.
- **Profiles for signed-in people or friends only.** The two differ only for people on the person's own server: there, who isn't a friend sees nothing of a friends-only profile but the name and avatar. Other servers can't find such a person by name and see only their name and a small avatar. Their friends on other servers count as signed in, though. Every post they write on their own wall, public ones too, goes to those friends as a friends-only post: to their own inboxes, addressed to the author's followers collection, so the friends' server keeps it for friends only. What anyone here says under it goes along. Their likes, comments and reactions under a friend's post go to that friend's server, which shows them to the post's readers. They can ask people on other servers to be friends, and write encrypted messages to their friends there. In groups, nothing they write leaves the server.
- **A change of that setting** applies to what is sent from then on. Copies other servers already have stay as they are, and deletions still reach them. A post sent to friends while the profile was hidden stays theirs there after the profile opens, and their replies to it are still taken.

## Trust and delivery

- **Every message is signed.** Server A signs each request with Alice's private key. Server B checks the signature with her public key before it believes anything. A server can only speak for its own people.
- **Everything is checked.** What arrives from another server is validated before our code uses it, and stored as plain text.
- **A server that is down gets it later.** Outgoing activities wait in a queue (Redis) and are retried later (one exception is in the list below).
- **Order is kept where it can be.** Changes between the same two people are sent one at a time, in the order they were made. If one fails and waits for a retry, a later one may still arrive first.

Where this lives in the code: [Module architecture](./architecture#how-a-post-reaches-other-servers). To try it on your machine, start [two servers for development](./federation-dev).

## Private messages

Private messages go between Pletyvo servers only, and they are [end-to-end encrypted](./encrypted-messages): the two servers pass on bytes neither can read.

```mermaid
sequenceDiagram
  actor Alice
  participant A as Server A
  participant B as Server B
  actor Bob

  Alice->>A: look up @bob@b.example
  A->>B: signed GET: Bob's key record
  B-->>A: his public keys (Bob has not blocked Alice)
  Note over Alice: check the record, make a chat key,<br/>wrap it to Bob and to herself, sign it
  Alice->>A: the chat key envelope, then the encrypted message
  A->>B: Create (ChatMessage) to Bob's inbox
  B->>A: signed GET: the chat key the message names
  A-->>B: the envelope
  B->>Bob: live event and push: "New message"
  Note over Bob: check the envelope, open his wrap, decrypt
```

### What is sent

A message travels as a `Create` of a `ChatMessage`, to the other person's own inbox and never to a shared one:

```json
{
  "type": "Create",
  "id": "https://a.example/e2ee/messages/019b2f6e-…#create",
  "actor": "https://a.example/users/alice",
  "to": "https://b.example/users/bob",
  "object": {
    "type": "ChatMessage",
    "id": "https://a.example/e2ee/messages/019b2f6e-…",
    "attributedTo": "https://a.example/users/alice",
    "to": "https://b.example/users/bob",
    "mediaType": "application/vnd.pletyvo.e2ee-message+json",
    "content": "{\"v\":1,\"clientId\":\"…\",\"keyId\":\"…\",\"ciphertext\":\"…\",\"attachments\":[{\"id\":\"…\",\"size\":65564}]}",
    "published": "2026-12-16T10:00:00Z"
  }
}
```

`content` is JSON as text: the format version, the id the sender's device gave the message, the id of the chat key it is encrypted under, the ciphertext (base64url, at most 32 KiB) and, for each file, its id on the sender's server and its encrypted size. Nothing else about the message leaves the server: no text, no file name, no key.

Server B takes the message when its id is on its sender's server, it is attributed to who sent it, and it is addressed to one person there alone. Then the rules are the same as between two people of one server: a friend's message lands in the chat, a stranger's first one opens a request (at most 5 messages, no files), and one from someone Bob blocked, or whose request he declined, is dropped. Server A is told of none of that.

Two more activities name a message by its id. An `Accept` says that the request the message opened was accepted. A `Delete` from its sender takes the message back, and both servers delete its ciphertext and files.

A message that changes how long the chat keeps messages also says the new value in `content`, as `retention`: `"0"` (kept), `"<n>m"` or `"<n>d"`, from `10m` to `3650d`. Its ciphertext says the same to the two people. Once someone in the chat has chosen a value, every message also says the chat's value and when it was chosen, as `chatRetention: { "value": "7d", "chosenAt": "…" }`, and so does every page of the outbox below. Server B keeps the newest choice it is told of, only in an accepted chat, whatever order they come in: a change that arrives after a newer one adds its line and changes nothing. Until someone chooses, each server applies its own default. Each server gives every new message an expiry by its own copy's value, counted from when it stores the message, and deletes the message, its row and its files, once that time has passed. A value a server can't read is skipped, and the message is stored all the same (devices show the line as unreadable). Older Pletyvo servers skip both fields.

### What one server asks another

Besides the inbox, each server answers four addresses, only to a `GET` signed by an actor of another server, and with `404` for whatever that actor may not have, whatever the reason:

| Address | Answers | To whom |
| --- | --- | --- |
| `/e2ee/keys/{username}` | A person's key record: public keys and their signature | The current version: any signed actor the person has not blocked. An older one (`?version=`): the other person of a conversation that has a chat key signed under it. Of a person whose profile is for signed-in people or friends only: their friends alone |
| `/e2ee/chat-keys/{keyId}` | A chat key envelope | The other person of its conversation |
| `/e2ee/outbox/{username}` | What the person sent to whoever asks, oldest first, in pages | The other person of that conversation. Of a person whose profile is for signed-in people or friends only: their friend alone |
| `/e2ee/files/{id}` | An encrypted file of a message | The other person of that conversation |

A server asks in the name of its own person, and only when that person's profile is one other servers can see, or the other person is their friend. Software that is not Pletyvo has none of these addresses. That is what keeps messages between Pletyvo servers: without a key record no chat key can be made, so nothing is ever sent.

### When a delivery is lost

- **A message.** When Bob opens the chat, server B asks server A's outbox for what Alice sent after the last message it read there, at most once a minute, and stores what it lacks. So a message lost on the way shows the next time the chat is opened, once both servers are up.
- **After a server was down.** Fedify stops delivering to a server once five deliveries to it have failed within ten minutes, and holds everything for it for the next 30 minutes, also when that server is back sooner. A message Alice sends meanwhile waits on server A, so Bob gets no live event and no push for it. He gets the message all the same by opening the chat: the catch-up above does not wait for the delivery. The numbers are Fedify's defaults, which Pletyvo does not change.
- **A chat key.** A message whose key has not arrived is stored anyway. Server B asks for the key at once, and again each time a device asks for the chat's keys while one is missing.
- **An `Accept`.** The outbox's answer also says whether the conversation is accepted, and a message from the person who received the request means the same.
- **A change of retention.** The outbox names it on its message, as `retention`, and each page says the chat's value as `chatRetention`. So the newest choice counts even when its message is gone, and the next message says it again anyway.
- **A file** stays on its sender's server until someone opens it. Then the reader's server fetches it with a signed request, checks its size against what the message announced, keeps its own copy and serves that. A browser never contacts the other server.

What is not healed:

- **A lost `Delete`.** The catch-up only moves forward, so a deletion that never arrived leaves the ciphertext on the other server.
- **A message that expired first.** Server A deletes a message once its time is up, whether or not server B has it yet, and the catch-up no longer finds it. A delivery already queued before can still arrive while Fedify retries it; server B then keeps it for its own retention, from its arrival.
- **A message stored again.** A server that deleted a message whose time was up no longer knows it had it. A send repeated with the same client id long after, or a catch-up from a server that keeps its copy longer, stores it again, with a new expiry.
- **What was sent during a block or a declined request.** After Bob unblocks Alice, or writes to her after declining, server B first moves past everything she sent meanwhile without storing it. Those messages never arrive. A message she sends right after the unblock is lost with them if its delivery fails before that first pass.
- **Order.** Messages of one chat leave in the order they were sent. If a delivery is retried, a later one may arrive first, and the receiving server orders by arrival. The real time is inside the encrypted message.

### Group chats

An [encrypted group chat](./encrypted-messages#group-chats) can have people on several Pletyvo servers. Say Alice on server A made the group, and Olena is on server B. Server A is the group's only authority: it has its messages, its list of people and the order of both. Server B passes on what Olena does, and has no copy of the group.

- **Can they?** A server says it takes part in its NodeInfo (`metadata.pletyvo.groupChats: 1`). A invites people of such servers only, and an owner who hides their profile from other servers can invite friends alone. When B doesn't answer, Alice reads that, not a "no".
- **What Olena does** (joining, leaving, reading, writing, reacting, a new chat key, muting) goes from B to A as a request signed with her key, over a small API between servers ([URLs](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md#encrypted-group-chats-with-people-of-other-servers)). A applies the same rules as for its own people, and B hands on the answer. Her device checks every signature in it, so neither server can add a person or write in someone's name.
- **What happens in the group** A tells B with one activity for all of B's people in it: an `Update` by the group's owner, holding a `ChatMessage`. It says what happened, by ids, and where each person now stands. Never a name, a text or a key:

```json
{
  "type": "Update",
  "id": "https://a.example/users/alice#group-chats/019b3a11-…",
  "actor": "https://a.example/users/alice",
  "to": ["https://b.example/users/olena"],
  "object": {
    "type": "ChatMessage",
    "id": "https://a.example/users/alice#group-chats/019b3a11-…/notice",
    "attributedTo": "https://a.example/users/alice",
    "to": ["https://b.example/users/olena"],
    "mediaType": "application/vnd.pletyvo.group-chat+json",
    "content": "{\"v\":1,\"chatId\":\"…\",\"groupId\":\"…\",\"what\":\"message\",\"messageId\":\"…\",\"at\":\"2026-12-29T10:00:00Z\",\"sender\":\"https://a.example/users/alice\",\"people\":[{\"member\":\"https://b.example/users/olena\",\"now\":{…}}]}"
  }
}
```

- **Late news.** Everything A says of where Olena stands carries the time by A's clock (`at`). B keeps the latest, in whatever order they arrive.
- **Files.** Olena's file waits on B until A has fetched it, with a signed request to `/e2ee/files/{id}`. A file of someone else comes to her through B, which asks A each time whether she may have it and keeps a copy for a day. A browser never contacts another server for a file. Stickers are the exception, as in [any chat](./encrypted-messages#stickers).
- **New keys.** When Olena starts over with new keys, B sends A her new key record, and she drops out of the groups there.

When something is lost or down:

- **A notice that never arrived** is made up for when Olena opens Messages: B asks A for all her groups there, at most once a minute. It asks only servers where she has a group already: if her first invitation from A is lost, the owner has to take it back and invite her again. An open group is read from A directly.
- **While A is down,** the list still shows the group. Its name is there if B has read it for her before; otherwise “Group chat” stands in its place until A answers. The chat says which server isn't answering, and a message that couldn't be sent waits on Olena's device with "Try again".
- **Leaving while A is down** works at once: the group goes from Olena's list, and B tells A when it can, for about two hours. If A never hears it, the others still see her in the group, and B shows her nothing of it.
- **When one server blocks the other,** nothing goes between them. If B blocks A, the groups kept on A are in no list on B. If A blocks B, people on B see those groups as when A isn't answering.

Not yet: moving a group to another server, or an owner who is on another server than the group.

## Reactions

A reaction is one emoji, given to a comment or to a private message. Each person has at most one on each; another emoji replaces it.

### To comments

Bob's reaction to Alice's comment goes to the comment's server as an `EmojiReact`, the activity Pleroma, Akkoma and Misskey use, with the emoji as its `content`:

```json
{
  "type": "EmojiReact",
  "id": "https://b.example/users/bob#reactions/019b3a…",
  "actor": "https://b.example/users/bob",
  "to": "https://a.example/users/alice",
  "object": "https://a.example/posts/019b39…",
  "content": "🔥"
}
```

Another emoji sends an `Undo` of the earlier `EmojiReact`, then the new one. Taking the reaction back sends an `Undo`. They leave in order, for each person and comment.

Coming in, server A keeps an `EmojiReact` whose `content` is one Unicode emoji, on a comment it holds, from someone who may read that comment. It replaces that person's earlier reaction, in the order they arrive. A notification tells Alice, grouped like likes.

When B shows the comments under a post on A, on a person's wall or a group's, it asks A for their reactions and who gave them, so Bob sees everyone's. On a person's wall, the reactions of people on B show as B keeps them, on their way to A or not, and A is never believed about who of them reacted. How many others did is A's word. People on A who show their profile to signed-in people only are counted but not named.

What is left out:

- **Posts.** Reactions go on comments only. An `EmojiReact` of a post is dropped.
- **Custom emoji.** A `:shortcode:` with a picture, as Misskey and Akkoma send, is dropped.
- **Misskey's emoji likes.** A `Like` that carries an emoji stays a plain like.
- **Mastodon** shows no emoji reactions and ignores them.

### To private messages

Between Pletyvo servers only, like the messages. A reaction goes to the other person's own inbox as an `EmojiReact` of the message, in the same media type as `ChatMessage`:

```json
{
  "type": "EmojiReact",
  "id": "https://b.example/e2ee/reactions/019b3b…",
  "actor": "https://b.example/users/bob",
  "to": "https://a.example/users/alice",
  "object": "https://a.example/e2ee/messages/019b2f6e-…",
  "mediaType": "application/vnd.pletyvo.e2ee-message+json",
  "content": "{\"v\":1,\"keyId\":\"…\",\"ciphertext\":\"…\"}",
  "published": "2026-12-20T10:00:00Z"
}
```

`content` holds the id of the chat key the reaction is under and its ciphertext, always 284 bytes: no server can read the emoji. `published` tells which of two reactions of one person is the newer. An `Undo` takes a reaction back and says when, so a reaction given after it stays. Server A keeps a reaction only from the other person of an accepted chat that neither of them blocked.

A reaction whose delivery is lost is not healed: the outbox catch-up carries messages, not reactions. It shows once the person reacts again.

## Groups across Pletyvo servers

A person on another Pletyvo server can be a member of a group here, and people here can be members of groups there. Software that isn't Pletyvo keeps the old way: following a public group and getting its public posts.

Say the group is on server A and Olena is on server B. Server A is the group's only authority: it decides who is in the group and what each person may see or do. Server B relays what Olena asks and keeps only what she needs.

- **Can they?** A server says it takes members of groups elsewhere in its NodeInfo (`metadata.pletyvo.groupMembers`). A invites people of such servers only; B relays only to such servers. Anyone else gets "this server can't join groups here yet".
- **Invitations and decisions.** A moderator invites `@olena@b.example` from the group's Members tab. A sends B an `Invite`, signed by the group. Approving her request sends an `Accept` of her `Join`; refusing it or taking the invitation back sends a `Reject`; removing or banning her sends a `Remove`. B keeps her copy of the membership by these and tells her.
- **Late messages.** Each membership has an id of its own on A, a new one whenever she joins, asks or is invited again, and a revision that goes up with each change. A puts them in its answers and in these activities (`instrument`: `{group}#memberships/{id}/{revision}`, without the revision when the membership ended). B remembers the last one that ended, so a `Remove` delivered again after Olena came back, or an answer asked for before it, changes nothing. An older server names no id, and B takes its messages as they come.
- **What Olena does herself.** Joining, asking to join, accepting, leaving, liking and reacting, writing, editing and deleting her posts and comments, and making group profiles go from B to A as requests signed with her key, through a small API between servers ([URLs](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md#members-of-groups-on-other-servers)). A answers at once, by the same rules as for its own people; B shows the answer. She writes with photos and stickers, hers or the group's: A fetches the pictures from B before it stores the post, and stores nothing if one can't be had. Each draft has an id, so one sent again because A's first answer was lost is posted once. Her videos go the same way, once B has processed them, to servers whose `groupMembers` is 3 or more; B tells her when the group's server doesn't take videos yet.
- **Her posts on other servers.** Olena's post in the group lives on A, which has no key of hers. So the group signs its `Create`, `Update` and `Delete`, to the servers of its members. A third server takes the group's word for who wrote a post on that group's wall, but never for people of A, who sign what they write, nor for its own people. Their posts it lets the group delete, not change. The group's followers on other software don't get such posts, as they take a post only from its author's server.
- **Roles.** A's admins and owners can make Olena a moderator, an admin or an owner, as anyone on A. She then approves requests, invites, removes and bans people, deletes posts and changes the group's settings from B's app: B sends each action to A, signed with her key, and A checks her role every time. When her role changes, A sends B an `Update` of the group with her as its `target`, and B asks A for her membership again. B keeps the role only to show it and to show her requests to join. Whoever runs B holds Olena's key, so they could act with any role she has. A group can have all its owners on other servers; if the last one's server closes, nobody can run the group as an owner. That's why the app asks before making someone an owner, and names their server.
- **Group profiles.** They live on A with the group. B asks A for them each time and never stores who plays one. The admins of both servers can see it.
- **Reading the group.** B asks A for the group's page and its posts in Olena's name, so she sees what a member sees. Every new post on the group's wall, posts for members included, goes from A to the servers of its members, with its edits and deletion. Posts for members are addressed to the group's members collection, never to the public or to the group's followers. B keeps them on the group's wall, where only its members on B read them, so they show in Olena's feed. Likes, comment counts and the reactions to comments come from A. When A's counts leave out a post for members that B still shows Olena, B asks A for her membership again, in the background: a removal whose `Remove` never arrived takes effect once A answers it. While A doesn't answer, B keeps her copy as it was. People on A who show their profile to signed-in people only show other servers just their name and a small avatar: B gets their name in the members list, never their posts or comments.
- **Notifications.** When someone comments on Olena's post, answers, likes or reacts to her comment, or shares her post, the group tells B, whichever server they are on: an `Announce` to Olena alone, holding a `Create`, `Like`, `EmojiReact` or `Announce` of what happened. When it is taken back, the group announces the `Undo` or `Delete`. B notifies her as she chose there. It takes such a message only from the group whose wall it is on, for an active member, and believes the group about who did it. The one thing it doesn't believe is words by someone on B: their comment must be one that was sent from B. A sends nothing about people who hide their profile from other servers. An older server gets the plain `Like` and `EmojiReact` of people on A instead.
- **Pictures and videos.** B copies the group's avatar and cover, and the pictures and videos of the posts it keeps, and serves them itself: Olena's browser never contacts A.
- **When she leaves.** Once nobody on B is an active member, B deletes its copies of the group's posts for members.
- **When A is down.** B shows the group as last known and says so; joining, leaving, liking and commenting answer that A can't be reached. A NodeInfo that answers a server error or "too many requests" is silence too, never a "no": B keeps Olena's membership and takes A's invitations again later.
- **Hidden groups.** A group can hide from search: it drops out of group search, topic lists and post search for anyone but its members, and asks other servers' directories to skip it (`discoverable: false`). Its address still finds it, so invitations work.

Not yet: managing the group's sticker packs from another server.

## Profiles across Pletyvo servers

Bob, on server B, opens Alice's page in the app, at `/u/@alice@a.example`. He sees what server A would show him: her profile, her wall with its older posts, her albums and photos. Server A decides what Bob may see. Server B asks in Bob's name and shows the answer, as it does for [groups](#groups-across-pletyvo-servers).

```mermaid
sequenceDiagram
  actor Bob
  participant B as Server B
  participant A as Server A

  Bob->>B: open @alice@a.example
  B->>A: signed GET: Alice's page, in Bob's name
  A-->>B: her page, as Bob may see it
  B->>A: signed GET: her posts
  A-->>B: the posts Bob may read
  Note over B: keep the posts,<br/>copy the pictures
  B->>Bob: her page and wall
```

- **Can they?** A server says in its NodeInfo that it answers for its people (`metadata.pletyvo.profiles`). B asks only such servers.
- **What A answers.** B's requests go through the API between servers, signed with Bob's key ([URLs](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md#people-of-other-servers)). Anyone from another server sees what a visitor who isn't signed in sees. A friend of Alice (both follows accepted) also reads the friends-only posts she wrote on her own wall. Posts that stay on the wall (`wall_only`) never leave A. A profile for signed-in people or friends only answers "not found", as do a banned person and an unknown name. A friend of its owner does see it: the page, the albums, and the owner's own posts, public ones too, each given as for friends, so B never shows them to anyone else. What others wrote on that wall stays on A.
- **What B keeps.** B asks again for each view, so nobody on B sees what A answered someone else. B keeps the posts it was shown on Alice's wall, by their address, as it keeps the posts A sends it. Each keeps the visibility A gave it, so a friends-only post shows on B only to Alice's friends there. Her albums are kept too, and shown only while A lists them for the viewer.
- **Pictures and videos.** B copies her avatar, cover, album photos and the pictures and videos of her posts, and serves them itself: Bob's browser never contacts A.
- **Likes and comments.** Bob's likes and comments on her posts go to A over ActivityPub, as for any post from another server. The counts and the pages of comments come from A, except for the comments of people on B, which B counts and shows as it keeps them: Bob's comment shows on B while it is on its way to A, or if A refuses it, and he can delete it on B. A says how many of a post's comments are by people on B, so none is counted twice.
- **Who may open it.** Only people signed in on B. Nothing is asked of a server that B blocks.
- **When A is down.** The page shows what Alice's public actor document says: her name, bio and avatar, and her cover when the document names it. It says that A isn't answering, and shows no counts or profile fields. The wall shows the posts kept on B that Bob may read. Her albums and photos answer that A can't be reached.

Not yet: writing on the wall of a person on another server.

### Avatars, covers and bios

B keeps the bio of every person and group from another server as plain text, and a copy of each person's avatar, whatever software their server runs. So feeds, comments, friend lists and search show them.

- **Avatar.** Copied in the background each time the address in the person's actor document changes. Until then, lists show the letter avatar. A picture that can't be had isn't asked for again for a day.
- **Cover.** Copied only when someone on B opens the person's page. The covers of people nobody looks at aren't copied.
- **Groups.** The avatar and cover of a group someone on B is in follow its document too.
- **Missing means removed.** An actor document or `Update` without a bio, avatar or cover clears B's copy. That is how the bio and cover of a hidden profile disappear from other servers.
- **Kept fresh.** Opening a person's page has B read their actor document again, at most once a day. At start, B also reads the documents of the people someone on B follows or is followed by, when it never read them: those it knew before it copied avatars.

## Profile changes

When Alice changes her name, bio, avatar or cover, server A sends an `Update` with her actor document (`Update(Person)`). It goes to the servers of her followers and friends, and of the groups elsewhere she is an active member of, since people there see her name and avatar. One delivery per server is enough. A group's change of name, description, avatar or cover, or of being hidden from search, goes the same way (`Update(Group)`), to the servers of its followers and members. One actor's changes go out in the order they were made.

When Alice hides her profile (shown to signed-in people or friends only), A sends one last `Update`. It holds the document anyone may still read: her name, a small avatar and her keys. The other servers then drop her bio and cover. While her profile stays hidden, nothing more goes out. Opening it again sends the whole document.

Coming in, an `Update` whose object is the actor that sent it refreshes what B keeps of that person or group: name, bio, avatar and cover. B takes it only for someone it already knows. An `Update` of another actor is ignored.

## What other software gets

- **Their people.** People on other software (Mastodon and the like), and on Pletyvo servers that don't answer for their people, get the basics on B: name, bio and a copy of their avatar, in lists and on their page. The page links to their full page on their own server.
- **Profile changes.** Other software gets the same `Update(Person)` and `Update(Group)`, and B takes theirs. Mastodon sends one when someone edits their profile, so names, bios and avatars follow changes both ways.

## Not built yet

- Sticker packs across servers. A person on server B will be able to collect a pack owned by someone on server A. B will copy the pack and A will send updates to B. For now, federated posts and comments carry stickers as images. In messages the browser loads the image from the sender’s server.
- The parts of groups and profiles across servers listed above under "Not yet". (Software that isn't Pletyvo can follow a public group here and get its posts.)
- Private messages with other fediverse software. They go between Pletyvo servers only, on purpose.
- Passing replies on to the other servers that have the post.
- A limit or block list for replies from other servers under public posts.
- A retry for a comment on a friends-only post when that post's server is down.
