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

1. **Finding Bob.** Alice types Bob's full address, `@bob@b.example`. Server A asks server B through WebFinger where Bob's profile is, then reads it. The profile holds Bob's public key. A keeps a copy of Bob in its own database, so the rest of the code treats him like anyone else.
2. **Becoming friends.** A friend request is a `Follow`. Bob gets a notification and answers it in the app, the same way as a request from someone on his own server. Friends are two people who follow each other, so when Bob accepts, server B sends an `Accept` and then Bob's own `Follow` back. Declining sends a `Reject`; taking a request back sends an `Undo`.
3. **Posts.** When Alice writes a post, server A sends a `Create` to the servers of her friends and followers. Server B stores a copy, and it appears in Bob's feed. Edits go as `Update`, deletions as `Delete`.
4. **Likes and comments.** Bob's like goes to server A as a `Like`, and taking it back as an `Undo`. A comment is a post that replies to Alice's post. It goes to the post's own server, which tells Alice and keeps the comment under her post.
5. **Ending the friendship.** Unfriending ends both follows. Server B then deletes its copies of Alice's friends-only posts, unless someone else there is still her friend.

## Who may see what

- **Public posts** of people whose profile is open to everyone go to every server where someone follows the author. One delivery per server is enough (the server's *shared inbox*).
- **Friends-only posts** leave the server only when the author wrote them on their own wall and their profile is open to everyone. They go only to the friends' own inboxes, one by one. Friends-only posts on someone else's wall stay on their server. If another server asks for such a post, it gets `404 Not Found` unless the request is signed by one of the author's friends.

## Trust and delivery

- **Every message is signed.** Server A signs each request with Alice's private key. Server B checks the signature with her public key before it believes anything. A server can only speak for its own people.
- **Everything is checked.** What arrives from another server is validated before our code uses it, and stored as plain text.
- **A server that is down gets it later.** Outgoing activities wait in a queue (Redis) and are retried later (one exception is in the list below).
- **Order is kept where it can be.** Changes between the same two people are sent one at a time, in the order they were made. If one fails and waits for a retry, a later one may still arrive first.

Where this lives in the code: [Module architecture](./architecture#how-a-post-reaches-other-servers). To try it on your machine, start [two servers for development](./federation-dev).

## Not built yet

- Groups on other servers, photo albums, profile pages and messages across servers. (People elsewhere can already follow a public group here and get its posts.)
- Passing replies on to the other servers that have the post.
- A limit or block list for replies from other servers under public posts.
- A retry for a comment on a friends-only post when that post's server is down.
