import { AuthorizationService } from '@nestjs/authorization';
import { DataSource } from 'typeorm';
import { ActivityLog } from '../src/common/activity-log.js';
import { newId } from '../src/common/ids.js';
import { InstanceUrls } from '../src/instance/instance-urls.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

describe('Posts and walls (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();

  const setWallPolicy = (person: Person, wallPolicy: string) =>
    http()
      .patch('/api/v1/profiles/me/settings')
      .set(person.auth)
      .send({ wallPolicy })
      .expect(200);

  const post = (
    by: Person,
    wall: string,
    content: string,
    visibility?: string,
  ) =>
    http()
      .post(`/api/v1/walls/${wall}/posts`)
      .set(by.auth)
      .send({ content, ...(visibility && { visibility }) });

  it('follows the wall owner’s policy for who may post', async () => {
    const owner = await registerUser(t);
    const visitor = await registerUser(t);
    const name = owner.account.username;

    // owner_only, the default
    const refused = await post(visitor, name, 'Hi!').expect(403);
    expect(refused.body.errorCode).toBe('WALL_CLOSED');
    await post(owner, 'me', 'My own wall').expect(201);

    await setWallPolicy(owner, 'signed_in');
    const created = await post(visitor, `@${name}`, 'Hi!').expect(201);
    // "visitor → on owner's wall"
    expect(created.body).toMatchObject({
      author: {
        username: visitor.account.username,
        handle: expect.stringMatching(/^@/),
      },
      wall: { username: name },
      text: 'Hi!',
      content: '<p>Hi!</p>',
      visibility: 'public',
      permissions: { edit: true, delete: true },
    });

    await setWallPolicy(owner, 'nobody_else');
    await post(visitor, name, 'Again').expect(403);
    await post(owner, 'me', 'Even me').expect(403);

    await http()
      .post(`/api/v1/walls/${name}/posts`)
      .send({ content: 'Guest' })
      .expect(401);
  });

  it('lets the wall owner delete someone else’s post, but not edit it', async () => {
    const owner = await registerUser(t);
    const author = await registerUser(t);
    await setWallPolicy(owner, 'signed_in');
    const { id } = (
      await post(author, owner.account.username, 'Original').expect(201)
    ).body;

    const ownersView = await http()
      .get(`/api/v1/posts/${id}`)
      .set(owner.auth)
      .expect(200);
    expect(ownersView.body.permissions).toEqual({
      edit: false,
      delete: true,
      comment: true,
      share: true,
      pin: false,
    });
    await http()
      .patch(`/api/v1/posts/${id}`)
      .set(owner.auth)
      .send({ content: 'Changed by owner' })
      .expect(403);

    const edited = await http()
      .patch(`/api/v1/posts/${id}`)
      .set(author.auth)
      .send({ content: 'Edited\nby the author' })
      .expect(200);
    expect(edited.body).toMatchObject({
      text: 'Edited\nby the author',
      content: '<p>Edited<br>by the author</p>',
      editedAt: expect.any(String),
    });

    const stranger = await registerUser(t);
    await http().delete(`/api/v1/posts/${id}`).set(stranger.auth).expect(403);
    await http().delete(`/api/v1/posts/${id}`).set(owner.auth).expect(204);
    await http().get(`/api/v1/posts/${id}`).expect(404);
    await http().delete(`/api/v1/posts/${id}`).set(author.auth).expect(404);

    // What was written is gone; the row stays for the federated id.
    const [row] = await t.app
      .get(DataSource)
      .query(
        'SELECT content_source, content_html, deleted_at FROM posts WHERE id = $1',
        [id],
      );
    expect(row).toMatchObject({
      content_source: '',
      content_html: '',
      deleted_at: expect.any(Date),
    });
  });

  it('pages a wall newest first, unaffected by posts added meanwhile', async () => {
    const owner = await registerUser(t);
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) {
      ids.push((await post(owner, 'me', `Post ${i}`).expect(201)).body.id);
    }
    const wall = `/api/v1/walls/${owner.account.username}/posts`;

    const first = (await http().get(wall).query({ limit: 2 }).expect(200)).body;
    expect(first.items.map((p: { text: string }) => p.text)).toEqual([
      'Post 5',
      'Post 4',
    ]);

    await post(owner, 'me', 'Newer 6').expect(201);
    await post(owner, 'me', 'Newer 7').expect(201);

    const second = (
      await http()
        .get(wall)
        .query({ limit: 2, cursor: first.nextCursor })
        .expect(200)
    ).body;
    expect(second.items.map((p: { text: string }) => p.text)).toEqual([
      'Post 3',
      'Post 2',
    ]);
    const last = (
      await http()
        .get(wall)
        .query({ limit: 2, cursor: second.nextCursor })
        .expect(200)
    ).body;
    expect(last.items.map((p: { id: string }) => p.id)).toEqual([ids[0]]);
    expect(last.nextCursor).toBeNull();

    await http().get(wall).query({ cursor: 'not-a-uuid' }).expect(400);
    await http().get(wall).query({ limit: 500 }).expect(400);
  });

  it('never lets markup from a post through', async () => {
    const owner = await registerUser(t);
    const text =
      '<script>alert(1)</script>\n"><img src=x onerror=alert(1)>\njavascript:alert(1) https://ok.example/"onmouseover="x';
    const { body } = await post(owner, 'me', text).expect(201);

    expect(body.text).toBe(text);
    expect(body.content).not.toMatch(/<(script|img)/i);
    expect(body.content).not.toMatch(/<a [^>]*(onmouseover|javascript:)/i);
    expect(body.content).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(body.content).toContain(
      '<a href="https://ok.example/" rel="nofollow noopener noreferrer ugc"',
    );
  });

  it('shows followers-only posts to their author and the wall owner, and hidden walls to nobody outside', async () => {
    const owner = await registerUser(t);
    const author = await registerUser(t);
    const stranger = await registerUser(t);
    await setWallPolicy(owner, 'signed_in');
    const limited = (
      await post(author, owner.account.username, 'Limited', 'followers').expect(
        201,
      )
    ).body.id;
    const open = (
      await post(author, owner.account.username, 'Open').expect(201)
    ).body.id;

    await http().get(`/api/v1/posts/${limited}`).expect(404);
    await http().get(`/api/v1/posts/${limited}`).set(stranger.auth).expect(404);
    await http().get(`/api/v1/posts/${limited}`).set(author.auth).expect(200);
    await http().get(`/api/v1/posts/${limited}`).set(owner.auth).expect(200);

    const wall = `/api/v1/walls/${owner.account.username}/posts`;
    const ids = (res: { body: { items: { id: string }[] } }) =>
      res.body.items.map((p) => p.id);
    expect(ids(await http().get(wall).expect(200))).toEqual([open]);
    expect(ids(await http().get(wall).set(owner.auth).expect(200))).toEqual([
      open,
      limited,
    ]);

    const profile = `/api/v1/profiles/${owner.account.username}`;
    expect((await http().get(profile).expect(200)).body.counts).toEqual({
      posts: 1,
      groups: 0,
      friends: 0,
      stickerPacks: 0,
      photos: 0,
    });
    expect(
      (await http().get(profile).set(owner.auth).expect(200)).body.counts,
    ).toEqual({ posts: 2, groups: 0, friends: 0, stickerPacks: 0, photos: 0 });

    await http()
      .patch('/api/v1/profiles/me/settings')
      .set(owner.auth)
      .send({ profileVisibility: 'signed_in' })
      .expect(200);
    await http().get(wall).expect(404);
    await http().get(`/api/v1/posts/${open}`).expect(404);
    await http().get(wall).set(stranger.auth).expect(200);
  });

  it('builds the feed from the user’s own wall', async () => {
    const me = await registerUser(t);
    const friend = await registerUser(t);
    await setWallPolicy(me, 'signed_in');
    await post(me, 'me', 'Mine').expect(201);
    await post(friend, me.account.username, 'From a friend').expect(201);
    await post(friend, 'me', 'Elsewhere').expect(201);

    const feed = (await http().get('/api/v1/feed').set(me.auth).expect(200))
      .body;
    expect(feed.items.map((p: { text: string }) => p.text)).toEqual([
      'From a friend',
      'Mine',
    ]);
    await http().get('/api/v1/feed').expect(401);
  });

  const befriend = async (a: Person, b: Person) => {
    await http()
      .post('/api/v1/friends/requests')
      .set(a.auth)
      .send({ address: t.app.get(InstanceUrls).handle(b.account.username) })
      .expect(200);
    await http()
      .post(`/api/v1/friends/requests/${a.account.username}/accept`)
      .set(b.auth)
      .expect(200);
  };

  it('adds friends’ walls to the feed, and shows them friends-only posts', async () => {
    const me = await registerUser(t);
    const friend = await registerUser(t);
    const asking = await registerUser(t);
    await befriend(me, friend);
    // Asked, not accepted: not a friend yet.
    await http()
      .post('/api/v1/friends/requests')
      .set(asking.auth)
      .send({ address: t.app.get(InstanceUrls).handle(me.account.username) })
      .expect(200);

    await post(friend, 'me', 'For everyone').expect(201);
    await post(friend, 'me', 'For friends', 'followers').expect(201);
    await post(friend, 'me', 'Only on my wall', 'wall_only').expect(201);
    await post(asking, 'me', 'From a stranger').expect(201);
    await post(asking, 'me', 'Stranger, friends only', 'followers').expect(201);

    const texts = (res: { body: { items: { text: string }[] } }) =>
      res.body.items.map((p) => p.text);
    expect(
      texts(await http().get('/api/v1/feed').set(me.auth).expect(200)),
    ).toEqual(['For friends', 'For everyone']);

    // On the friend's wall, the friends-only post too; not to others.
    const wall = `/api/v1/walls/${friend.account.username}/posts`;
    expect(texts(await http().get(wall).set(me.auth).expect(200))).toEqual([
      'Only on my wall',
      'For friends',
      'For everyone',
    ]);
    expect(texts(await http().get(wall).set(asking.auth).expect(200))).toEqual([
      'Only on my wall',
      'For everyone',
    ]);
    const limited = (await http().get(wall).set(friend.auth).expect(200)).body
      .items[1].id as string;
    await http().get(`/api/v1/posts/${limited}`).set(me.auth).expect(200);
    await http().get(`/api/v1/posts/${limited}`).set(asking.auth).expect(404);

    // Friends no more: gone from the feed, and the friends-only post with it.
    await http()
      .delete(`/api/v1/friends/${friend.account.username}`)
      .set(me.auth)
      .expect(204);
    expect(
      texts(await http().get('/api/v1/feed').set(me.auth).expect(200)),
    ).toEqual([]);
    await http().get(`/api/v1/posts/${limited}`).set(me.auth).expect(404);
  });

  it('leaves out the walls of people the user follows one way', async () => {
    const me = await registerUser(t);
    const followed = await registerUser(t);
    // Accepted, but not followed back: not a friend.
    await t.app.get(DataSource).query(
      `INSERT INTO "follows" ("id", "follower_actor_id", "followed_actor_id", "status")
       SELECT $1, follower.id, followed.id, 'accepted'
         FROM "actors" follower, "actors" followed
        WHERE follower.username = $2 AND follower.domain IS NULL
          AND followed.username = $3 AND followed.domain IS NULL`,
      [newId(), me.account.username, followed.account.username],
    );
    await post(followed, 'me', 'Followed, for everyone').expect(201);

    const texts = (res: { body: { items: { text: string }[] } }) =>
      res.body.items.map((p) => p.text);
    expect(
      texts(await http().get('/api/v1/feed').set(me.auth).expect(200)),
    ).toEqual([]);
  });

  it('shows the owner’s friends only the owner’s friends-only posts, not a guest’s', async () => {
    const owner = await registerUser(t);
    const guest = await registerUser(t);
    const ownerFriend = await registerUser(t);
    const guestFriend = await registerUser(t);
    await befriend(owner, ownerFriend);
    await befriend(guest, guestFriend);
    // To read, and comment on, the owner's friends-only post.
    await befriend(guest, owner);
    await setWallPolicy(owner, 'signed_in');

    const name = owner.account.username;
    const ownersPost = (
      await post(owner, 'me', 'Owner, for friends', 'followers').expect(201)
    ).body.id as string;
    const guestsPost = (
      await post(guest, name, 'Guest, for owner', 'followers').expect(201)
    ).body.id as string;
    await post(guest, name, 'Guest, for everyone').expect(201);
    await http()
      .post(`/api/v1/posts/${ownersPost}/comments`)
      .set(guest.auth)
      .send({ content: 'Guest’s comment' })
      .expect(201);

    const texts = (res: { body: { items: { text: string }[] } }) =>
      res.body.items.map((p) => p.text);
    const wall = `/api/v1/walls/${name}/posts`;

    // The owner's friend: the owner's own friends-only post, not the guest's.
    expect(
      texts(await http().get('/api/v1/feed').set(ownerFriend.auth).expect(200)),
    ).toEqual(['Guest, for everyone', 'Owner, for friends']);
    expect(
      texts(await http().get(wall).set(ownerFriend.auth).expect(200)),
    ).toEqual(['Guest, for everyone', 'Owner, for friends']);
    await http()
      .get(`/api/v1/posts/${guestsPost}`)
      .set(ownerFriend.auth)
      .expect(404);
    await http()
      .get(`/api/v1/posts/${ownersPost}`)
      .set(ownerFriend.auth)
      .expect(200);
    // Comments go with their post, whoever wrote them.
    expect(
      texts(
        await http()
          .get(`/api/v1/posts/${ownersPost}/comments`)
          .set(ownerFriend.auth)
          .expect(200),
      ),
    ).toEqual(['Guest’s comment']);

    // The guest's friend: not the owner's, so nothing friends-only there.
    expect(
      texts(await http().get('/api/v1/feed').set(guestFriend.auth).expect(200)),
    ).toEqual([]);
    expect(
      texts(await http().get(wall).set(guestFriend.auth).expect(200)),
    ).toEqual(['Guest, for everyone']);
    await http()
      .get(`/api/v1/posts/${guestsPost}`)
      .set(guestFriend.auth)
      .expect(404);

    // Its author and the wall's owner still read it.
    await http().get(`/api/v1/posts/${guestsPost}`).set(owner.auth).expect(200);
    await http().get(`/api/v1/posts/${guestsPost}`).set(guest.auth).expect(200);
    expect(texts(await http().get(wall).set(owner.auth).expect(200))).toEqual([
      'Guest, for everyone',
      'Guest, for owner',
      'Owner, for friends',
    ]);
  });

  it('serves the API under /api/v1 only, leaving /posts/:id to federation', async () => {
    const owner = await registerUser(t);
    const { id, url } = (await post(owner, 'me', 'Where am I?').expect(201))
      .body;
    expect(new URL(url).pathname).toBe(`/posts/${id}`);
    // The post's address is federation's: a browser goes on to the web app.
    await http()
      .get(`/posts/${id}`)
      .expect(302)
      .expect('Location', `${t.origin}/p/${id}`);
    await http().get(`/api/v1/posts/${id}`).expect(200);
    await http().get('/api/v1/posts/not-a-uuid').expect(400);
  });

  it('answers 404, and logs nothing, to an edit or deletion that a deletion overtook', async () => {
    const owner = await registerUser(t);
    const authorization = t.app.get(AuthorizationService);
    const record = vi.spyOn(t.app.get(ActivityLog), 'record');
    const authorize = authorization.authorize.bind(authorization);
    /** Lets the request pass its checks, then deletes the post under it. */
    const deleteAfterChecks = (id: string) =>
      vi
        .spyOn(authorization, 'authorize')
        .mockImplementationOnce(async (...args) => {
          await authorize(...args);
          await http()
            .delete(`/api/v1/posts/${id}`)
            .set(owner.auth)
            .expect(204);
        });

    const edited = (await post(owner, 'me', 'First').expect(201)).body;
    deleteAfterChecks(edited.id);
    await http()
      .patch(`/api/v1/posts/${edited.id}`)
      .set(owner.auth)
      .send({ content: 'Too late' })
      .expect(404);

    const deleted = (await post(owner, 'me', 'Second').expect(201)).body;
    deleteAfterChecks(deleted.id);
    await http()
      .delete(`/api/v1/posts/${deleted.id}`)
      .set(owner.auth)
      .expect(404);

    expect(record.mock.calls.map(([event]) => event)).toEqual([
      'post.created',
      'post.deleted',
      'post.created',
      'post.deleted',
    ]);
    vi.restoreAllMocks();
  });

  it('logs post activity with ids only', async () => {
    const owner = await registerUser(t);
    const record = vi.spyOn(t.app.get(ActivityLog), 'record');
    const { id } = (await post(owner, 'me', 'Secret words').expect(201)).body;
    await http().delete(`/api/v1/posts/${id}`).set(owner.auth).expect(204);

    expect(record.mock.calls.map(([event]) => event)).toEqual([
      'post.created',
      'post.deleted',
    ]);
    expect(record.mock.calls[0][1]).toEqual({
      userId: expect.any(String),
      actorId: expect.any(String),
      postId: id,
    });
    expect(JSON.stringify(record.mock.calls)).not.toContain('Secret');
    record.mockRestore();
  });
});
