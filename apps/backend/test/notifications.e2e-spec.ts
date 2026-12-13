import { randomBytes } from 'node:crypto';
import { createTestApp, registerUser, type TestApp } from './support/app.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

interface NotificationBody {
  id: string;
  type: string;
  actors: { username: string }[];
  actorCount: number;
  post: { id: string; excerpt: string; wall: { username: string } } | null;
  comment: { id: string; excerpt: string } | null;
  group: { username: string } | null;
  friendship: string | null;
  read: boolean;
}

describe('Notifications (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();
  const name = (person: Person) => person.account.username;

  const list = async (of: Person, query: Record<string, string> = {}) =>
    (
      await http()
        .get('/api/v1/notifications')
        .query(query)
        .set(of.auth)
        .expect(200)
    ).body.items as NotificationBody[];
  const unread = async (of: Person) =>
    (
      await http()
        .get('/api/v1/notifications/unread-count')
        .set(of.auth)
        .expect(200)
    ).body.count as number;
  /** Notifications are written after the response, on their own: wait for them. */
  const eventually = <T>(check: () => Promise<T>) =>
    vi.waitFor(check, { timeout: 5000, interval: 50 });
  const listOf = (of: Person, length: number) =>
    eventually(async () => {
      const items = await list(of);
      expect(items).toHaveLength(length);
      return items;
    });

  const askFriend = (from: Person, to: Person) =>
    http()
      .post('/api/v1/friends/requests')
      .set(from.auth)
      .send({ address: name(to) })
      .expect(200);

  it('tells about a friend request, and its answer', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    await askFriend(olena, ivan);

    const [request] = await listOf(ivan, 1);
    expect(request).toMatchObject({
      type: 'friend_request',
      actors: [{ username: name(olena) }],
      actorCount: 1,
      friendship: 'incoming',
      read: false,
      post: null,
    });
    expect(await unread(ivan)).toBe(1);
    expect(await list(olena)).toEqual([]);

    await http()
      .post(`/api/v1/friends/requests/${name(olena)}/accept`)
      .set(ivan.auth)
      .expect(200);
    const [accepted] = await listOf(olena, 1);
    expect(accepted).toMatchObject({
      type: 'friend_accepted',
      actors: [{ username: name(ivan) }],
      friendship: 'friends',
    });
    // The request stays, showing where they stand now.
    expect((await list(ivan))[0]).toMatchObject({
      id: request.id,
      friendship: 'friends',
    });
  });

  it('takes back a request withdrawn', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    await askFriend(olena, ivan);
    await listOf(ivan, 1);
    await http()
      .delete(`/api/v1/friends/requests/${name(ivan)}`)
      .set(olena.auth)
      .expect(204);
    await listOf(ivan, 0);
  });

  it('reads one, reads all up to what was seen, and dismisses', async () => {
    const owner = await registerUser(t);
    const askers = [
      await registerUser(t),
      await registerUser(t),
      await registerUser(t),
    ];
    for (const asker of askers) {
      await askFriend(asker, owner);
      // In order, so the newest is the last one asked.
      await listOf(owner, askers.indexOf(asker) + 1);
    }
    const [newest, middle, oldest] = await list(owner);

    await http()
      .post(`/api/v1/notifications/${oldest.id}/read`)
      .set(owner.auth)
      .expect(204);
    expect(await unread(owner)).toBe(2);

    await http()
      .post('/api/v1/notifications/read-all')
      .set(owner.auth)
      .send({ upTo: middle.id })
      .expect(204);
    expect(await unread(owner)).toBe(1);
    expect((await list(owner)).map((item) => item.read)).toEqual([
      false,
      true,
      true,
    ]);

    await http()
      .delete(`/api/v1/notifications/${newest.id}`)
      .set(owner.auth)
      .expect(204);
    expect((await list(owner)).map((item) => item.id)).toEqual([
      middle.id,
      oldest.id,
    ]);
  });

  it("answers 404 for a notification that isn't the user's", async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    await askFriend(olena, ivan);
    const [request] = await listOf(ivan, 1);
    for (const call of [
      http().post(`/api/v1/notifications/${request.id}/read`),
      http().delete(`/api/v1/notifications/${request.id}`),
    ]) {
      const res = await call.set(olena.auth).expect(404);
      expect(res.body.errorCode).toBe('NOTIFICATION_NOT_FOUND');
    }
    await http()
      .post('/api/v1/notifications/not-an-id/read')
      .set(olena.auth)
      .expect(400);
  });

  it('keeps settings, and writes nothing of a type turned off', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const settings = () =>
      http().get('/api/v1/notifications/settings').set(ivan.auth).expect(200);
    expect((await settings()).body).toEqual({ mutedTypes: [] });

    await http()
      .patch('/api/v1/notifications/settings')
      .set(ivan.auth)
      .send({ mutedTypes: ['friend_request', 'nope'] })
      .expect(400);
    const updated = await http()
      .patch('/api/v1/notifications/settings')
      .set(ivan.auth)
      .send({ mutedTypes: ['friend_request'] })
      .expect(200);
    expect(updated.body).toEqual({ mutedTypes: ['friend_request'] });
    expect((await settings()).body).toEqual({ mutedTypes: ['friend_request'] });

    await askFriend(olena, ivan);
    // Accepting tells Olena, whose types are all on: once that is written,
    // the request (emitted before it) has been handled too.
    await http()
      .post(`/api/v1/friends/requests/${name(olena)}/accept`)
      .set(ivan.auth)
      .expect(200);
    await listOf(olena, 1);
    expect(await list(ivan)).toEqual([]);
  });

  it("tells a person about a post on their wall, and forgets it when it's deleted", async () => {
    const owner = await registerUser(t);
    const writer = await registerUser(t);
    await http()
      .patch('/api/v1/profiles/me/settings')
      .set(owner.auth)
      .send({ wallPolicy: 'signed_in' })
      .expect(200);
    const created = await http()
      .post(`/api/v1/walls/${name(owner)}/posts`)
      .set(writer.auth)
      .send({ content: 'Вітаю з днем народження! '.repeat(10) })
      .expect(201);

    const [wallPost] = await listOf(owner, 1);
    expect(wallPost).toMatchObject({
      type: 'wall_post',
      actors: [{ username: name(writer) }],
      post: {
        id: created.body.id,
        excerpt: expect.stringMatching(/^Вітаю з днем народження!.*…$/),
        wall: { username: name(owner) },
      },
    });

    await http()
      .delete(`/api/v1/posts/${created.body.id}`)
      .set(owner.auth)
      .expect(204);
    await listOf(owner, 0);
  });

  /** A public post of `by`'s, on their own wall, and a way to comment on it. */
  const postOf = async (by: Person) => {
    const { id } = (
      await http()
        .post('/api/v1/walls/me/posts')
        .set(by.auth)
        .send({ content: 'Мій пост' })
        .expect(201)
    ).body as { id: string };
    const comment = async (who: Person, content: string) =>
      (
        await http()
          .post(`/api/v1/posts/${id}/comments`)
          .set(who.auth)
          .send({ content })
          .expect(201)
      ).body as { id: string };
    return { id, comment };
  };

  it("tells a post's author of comments on it, and forgets one deleted", async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const { id, comment } = await postOf(olena);

    // Her own comment tells her nothing; Ivan's, written after it, does.
    await comment(olena, 'Дякую всім');
    const ivans = await comment(ivan, 'Гарний пост');
    const [told] = await listOf(olena, 1);
    expect(told).toMatchObject({
      type: 'comment',
      actors: [{ username: name(ivan) }],
      actorCount: 1,
      post: { id, excerpt: 'Мій пост' },
      comment: { id: ivans.id, excerpt: 'Гарний пост' },
    });
    expect(await list(ivan)).toEqual([]);

    await http().delete(`/api/v1/posts/${ivans.id}`).set(ivan.auth).expect(204);
    await listOf(olena, 0);
  });

  it('writes nothing of comments once they are turned off', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    await http()
      .patch('/api/v1/notifications/settings')
      .set(olena.auth)
      .send({ mutedTypes: ['comment'] })
      .expect(200);
    const { id, comment } = await postOf(olena);

    await comment(ivan, 'Гарний пост');
    // The like, given after the comment, is told: the comment was handled.
    await http().put(`/api/v1/posts/${id}/like`).set(ivan.auth).expect(200);
    const [told] = await listOf(olena, 1);
    expect(told.type).toBe('like');
  });

  it('tells about group invitations, requests to join and their approval', async () => {
    const owner = await registerUser(t);
    const asker = await registerUser(t);
    const invitee = await registerUser(t);
    const slug = `g_${randomBytes(4).toString('hex')}`;
    await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: 'Group', joinPolicy: 'request' })
      .expect(201);

    await http()
      .post(`/api/v1/groups/${slug}/join`)
      .set(asker.auth)
      .expect(200);
    const [request] = await listOf(owner, 1);
    expect(request).toMatchObject({
      type: 'group_join_request',
      actors: [{ username: name(asker) }],
      group: { username: slug },
    });

    await http()
      .patch(`/api/v1/groups/${slug}/members/${name(asker)}`)
      .set(owner.auth)
      .send({ status: 'active' })
      .expect(200);
    const [approved] = await listOf(asker, 1);
    expect(approved).toMatchObject({
      type: 'group_join_approved',
      actors: [{ username: name(owner) }],
      group: { username: slug },
    });

    await http()
      .post(`/api/v1/groups/${slug}/invitations`)
      .set(owner.auth)
      .send({ handle: name(invitee) })
      .expect(201);
    const [invitation] = await listOf(invitee, 1);
    expect(invitation).toMatchObject({
      type: 'group_invite',
      actors: [{ username: name(owner) }],
      group: { username: slug },
    });

    const groupsOnly = await list(owner, { types: 'group_join_request' });
    expect(groupsOnly.map((item) => item.id)).toEqual([request.id]);
    await http()
      .get('/api/v1/notifications')
      .query({ types: 'like,nope' })
      .set(owner.auth)
      .expect(400);
  });

  /** A group that takes requests, with `moderator` as one of its moderators. */
  const moderatedGroup = async () => {
    const owner = await registerUser(t);
    const moderator = await registerUser(t);
    const slug = `g_${randomBytes(4).toString('hex')}`;
    await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: 'Group', joinPolicy: 'request' })
      .expect(201);
    const join = (who: Person) =>
      http().post(`/api/v1/groups/${slug}/join`).set(who.auth).expect(200);
    const member = (who: Person) =>
      http()
        .patch(`/api/v1/groups/${slug}/members/${name(who)}`)
        .set(owner.auth);
    await join(moderator);
    await member(moderator).send({ status: 'active' }).expect(200);
    await member(moderator).send({ role: 'moderator' }).expect(200);
    // Their own request's approval: read, so only what comes next counts.
    const [approved] = await listOf(moderator, 1);
    await http()
      .post('/api/v1/notifications/read-all')
      .set(moderator.auth)
      .send({ upTo: approved.id })
      .expect(204);
    return { owner, moderator, slug, join, member };
  };
  const requestsOf = (of: Person, length: number) =>
    eventually(async () =>
      expect(await list(of, { types: 'group_join_request' })).toHaveLength(
        length,
      ),
    );

  it('takes back requests to join and invitations that ended', async () => {
    const { owner, moderator, slug, join } = await moderatedGroup();
    const [asker, refused, invitee] = await Promise.all([
      registerUser(t),
      registerUser(t),
      registerUser(t),
    ]);

    // Taken back by who asked.
    await join(asker);
    await requestsOf(moderator, 1);
    await http()
      .post(`/api/v1/groups/${slug}/leave`)
      .set(asker.auth)
      .expect(204);
    await requestsOf(moderator, 0);

    // Refused by a moderator.
    await join(refused);
    await requestsOf(moderator, 1);
    await http()
      .delete(`/api/v1/groups/${slug}/members/${name(refused)}`)
      .set(owner.auth)
      .expect(204);
    await requestsOf(moderator, 0);

    // Turned down by who was invited.
    await http()
      .post(`/api/v1/groups/${slug}/invitations`)
      .set(owner.auth)
      .send({ handle: name(invitee) })
      .expect(201);
    await listOf(invitee, 1);
    await http()
      .post(`/api/v1/groups/${slug}/leave`)
      .set(invitee.auth)
      .expect(204);
    await listOf(invitee, 0);
  }, 15_000);

  it('hides a request to join from who stopped moderating', async () => {
    const { owner, moderator, join, member } = await moderatedGroup();
    const asker = await registerUser(t);
    await join(asker);
    await requestsOf(moderator, 1);
    expect(await unread(moderator)).toBe(1);

    await member(moderator).send({ role: 'member' }).expect(200);
    await requestsOf(moderator, 0);
    expect(await unread(moderator)).toBe(0);
    // Still there for who moderates.
    expect(
      (await list(owner, { types: 'group_join_request' })).map(
        (item) => item.actors[0].username,
      ),
    ).toContain(name(asker));
  }, 15_000);

  it('is for signed-in people only', async () => {
    await http().get('/api/v1/notifications').expect(401);
    await http().get('/api/v1/notifications/unread-count').expect(401);
  });
});
