import { ActivityLog } from '../src/common/activity-log.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

let groups = 0;
/** A slug unique within the run. */
const newSlug = () => {
  groups += 1;
  return `group_${process.pid}_${groups}`.slice(0, 30);
};

describe('Groups (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();

  const createGroup = async (
    owner: Person,
    fields: Record<string, unknown> = {},
  ) => {
    const slug = newSlug();
    const res = await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: `Group ${slug}`, ...fields })
      .expect(201);
    return res.body as { slug: string; handle: string };
  };
  const join = (person: Person, slug: string) =>
    http().post(`/api/v1/groups/${slug}/join`).set(person.auth);
  const leave = (person: Person, slug: string) =>
    http().post(`/api/v1/groups/${slug}/leave`).set(person.auth);
  const members = (person: Person, slug: string, status = 'active') =>
    http()
      .get(`/api/v1/groups/${slug}/members`)
      .query({ status })
      .set(person.auth);
  const changeMember = (
    by: Person,
    slug: string,
    member: Person,
    change: Record<string, unknown>,
  ) =>
    http()
      .patch(`/api/v1/groups/${slug}/members/${member.account.username}`)
      .set(by.auth)
      .send(change);
  const names = (res: { body: { items: { actor: { username: string } }[] } }) =>
    res.body.items.map((m) => m.actor.username);

  it('creates a group with its creator as owner, joins and leaves it', async () => {
    const owner = await registerUser(t);
    const ivan = await registerUser(t);
    const created = await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({
        slug: ' Kyiv_Cats_' + process.pid,
        name: 'Коти Києва',
        description: 'Про котів.\n\nІ кішок.',
        topics: ['Коти', 'kyiv', 'коти'],
        joinPolicy: 'open',
        accent: 'oak',
      })
      .expect(201);
    const slug = `kyiv_cats_${process.pid}`;
    expect(created.body).toMatchObject({
      slug,
      handle: expect.stringMatching(new RegExp(`^@${slug}@`)),
      url: expect.stringMatching(new RegExp(`/groups/${slug}$`)),
      name: 'Коти Києва',
      description: 'Про котів.\n\nІ кішок.',
      topics: ['коти', 'kyiv'],
      joinPolicy: 'open',
      postPolicy: 'members',
      appearance: { accent: 'oak', coverPattern: 'weave' },
      counts: { members: 1, posts: 0 },
      membership: { role: 'owner', status: 'active' },
      permissions: { edit: true, post: true, moderate: true },
    });

    const guestView = await http().get(`/api/v1/groups/${slug}`).expect(200);
    expect(guestView.body).toMatchObject({
      membership: null,
      permissions: { edit: false, post: false, moderate: false },
    });

    const joined = await join(ivan, slug).expect(200);
    expect(joined.body).toMatchObject({
      role: 'member',
      status: 'active',
      joinedAt: expect.any(String),
    });
    await join(ivan, slug).expect(200); // again: nothing changes
    expect(names(await members(ivan, slug).expect(200))).toEqual([
      owner.account.username,
      ivan.account.username,
    ]);
    expect(
      (
        await http()
          .get(`/api/v1/profiles/${ivan.account.username}`)
          .expect(200)
      ).body.counts.groups,
    ).toBe(1);

    await leave(ivan, slug).expect(204);
    await leave(ivan, slug).expect(404);
    const after = await http().get(`/api/v1/groups/${slug}`).expect(200);
    expect(after.body.counts.members).toBe(1);
    await http().get(`/api/v1/groups/${slug}/members`).expect(401);
  });

  it('shares one namespace with usernames and keeps the slug fixed', async () => {
    const owner = await registerUser(t);
    const taken = await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug: owner.account.username, name: 'Mine' })
      .expect(409);
    expect(taken.body.errorCode).toBe('NAME_TAKEN');
    await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug: 'mine', name: 'Reserved' })
      .expect(400);
    await http()
      .post('/api/v1/groups')
      .send({ slug: newSlug(), name: 'Guest' })
      .expect(401);

    const { slug } = await createGroup(owner);
    const fixed = await http()
      .patch(`/api/v1/groups/${slug}`)
      .set(owner.auth)
      .send({ slug: 'renamed', name: 'Renamed' })
      .expect(400);
    expect(fixed.body.issues).toEqual([
      { path: 'slug', message: expect.any(String) },
    ]);
    // A person's name isn't a group.
    await http()
      .get(`/api/v1/groups/${owner.account.username}`)
      .expect(404)
      .expect((res) => expect(res.body.errorCode).toBe('GROUP_NOT_FOUND'));
  });

  it('lets admins and owners change the group, and nobody else', async () => {
    const owner = await registerUser(t);
    const member = await registerUser(t);
    const { slug } = await createGroup(owner);
    await join(member, slug).expect(200);

    const edit = (by: Person, body: Record<string, unknown>) =>
      http().patch(`/api/v1/groups/${slug}`).set(by.auth).send(body);
    await edit(member, { name: 'Taken over' }).expect(403);
    await edit(owner, { accent: 'neon' }).expect(400);
    await edit(owner, { name: null }).expect(400);

    await changeMember(owner, slug, member, { role: 'admin' }).expect(200);
    const changed = await edit(member, {
      name: 'Renamed',
      description: null,
      topics: ['music'],
      postPolicy: 'admins',
      coverPattern: 'none',
    }).expect(200);
    expect(changed.body).toMatchObject({
      name: 'Renamed',
      description: null,
      topics: ['music'],
      postPolicy: 'admins',
      appearance: { coverPattern: 'none' },
      permissions: { edit: true },
    });
  });

  it('finds groups by name, slug and topic, page by page', async () => {
    const owner = await registerUser(t);
    const tag = `t${process.pid}`;
    const a = await createGroup(owner, {
      name: 'Гурток вишивки',
      topics: [tag],
    });
    const b = await createGroup(owner, { name: 'Вишивка 100%', topics: [tag] });
    const c = await createGroup(owner, {
      name: 'Кіноклуб',
      topics: [tag, 'кіно'],
    });
    const slugs = (res: { body: { items: { slug: string }[] } }) =>
      res.body.items.map((g) => g.slug);

    const byTopic = await http()
      .get('/api/v1/groups')
      .query({ topic: tag.toUpperCase(), limit: 2 })
      .expect(200);
    expect(slugs(byTopic)).toEqual([c.slug, b.slug]);
    const next = await http()
      .get('/api/v1/groups')
      .query({ topic: tag, limit: 2, cursor: byTopic.body.nextCursor })
      .expect(200);
    expect(slugs(next)).toEqual([a.slug]);
    expect(next.body.nextCursor).toBeNull();

    const byName = await http()
      .get('/api/v1/groups')
      .query({ query: 'ВИШИВ', topic: tag })
      .expect(200);
    expect(slugs(byName)).toEqual([b.slug, a.slug]);
    expect(byName.body.items[0]).toMatchObject({
      name: 'Вишивка 100%',
      counts: { members: 1 },
      membership: null,
    });
    // `%` and `_` match only themselves.
    expect(
      slugs(
        await http()
          .get('/api/v1/groups')
          .query({ query: '100%', topic: tag })
          .expect(200),
      ),
    ).toEqual([b.slug]);
    expect(
      slugs(
        await http()
          .get('/api/v1/groups')
          .query({ query: '%', topic: tag })
          .expect(200),
      ),
    ).toEqual([b.slug]);
    const bySlug = await http()
      .get('/api/v1/groups')
      .query({ query: c.slug.toUpperCase() })
      .set(owner.auth)
      .expect(200);
    expect(bySlug.body.items).toEqual([
      expect.objectContaining({
        slug: c.slug,
        membership: expect.objectContaining({ role: 'owner' }),
      }),
    ]);
    await http().get('/api/v1/groups').query({ topic: '#bad' }).expect(400);
  });

  it('takes requests to join a closed group, for moderators to answer', async () => {
    const owner = await registerUser(t);
    const olena = await registerUser(t);
    const petro = await registerUser(t);
    const { slug } = await createGroup(owner, { joinPolicy: 'request' });

    expect((await join(olena, slug).expect(200)).body).toMatchObject({
      status: 'pending',
      joinedAt: null,
    });
    await join(petro, slug).expect(200);
    expect(names(await members(owner, slug).expect(200))).toEqual([
      owner.account.username,
    ]);
    await members(olena, slug, 'pending').expect(403);
    expect(names(await members(owner, slug, 'pending').expect(200))).toEqual([
      olena.account.username,
      petro.account.username,
    ]);
    const mine = await http()
      .get('/api/v1/groups/mine')
      .query({ status: 'pending' })
      .set(olena.auth)
      .expect(200);
    expect(mine.body.items).toEqual([
      expect.objectContaining({
        slug,
        membership: expect.objectContaining({ status: 'pending' }),
      }),
    ]);

    // Only a moderator approves, and only a request.
    await changeMember(olena, slug, olena, { status: 'active' }).expect(403);
    const approved = await changeMember(owner, slug, olena, {
      status: 'active',
    }).expect(200);
    expect(approved.body).toMatchObject({
      actor: { username: olena.account.username },
      status: 'active',
      role: 'member',
      joinedAt: expect.any(String),
    });
    // Refused: the request is gone, and Petro may ask again.
    await http()
      .delete(`/api/v1/groups/${slug}/members/${petro.account.username}`)
      .set(owner.auth)
      .expect(204);
    expect(names(await members(owner, slug, 'pending').expect(200))).toEqual(
      [],
    );
    await join(petro, slug).expect(200);
    // Taking a request back is leaving.
    await leave(petro, slug).expect(204);
  });

  it('lets only invited people into an invitation-only group', async () => {
    const owner = await registerUser(t);
    const guest = await registerUser(t);
    const stranger = await registerUser(t);
    const { slug } = await createGroup(owner, { joinPolicy: 'invite' });

    const refused = await join(guest, slug).expect(403);
    expect(refused.body.errorCode).toBe('INVITE_ONLY');

    const invite = (by: Person, handle: string) =>
      http()
        .post(`/api/v1/groups/${slug}/invitations`)
        .set(by.auth)
        .send({ handle });
    await invite(stranger, guest.account.username).expect(403);
    await invite(owner, 'nobody_here').expect(404);
    const invited = await invite(owner, `@${guest.account.username}`).expect(
      201,
    );
    expect(invited.body).toMatchObject({
      actor: { username: guest.account.username },
      status: 'invited',
    });
    const again = await invite(owner, guest.account.username).expect(409);
    expect(again.body.errorCode).toBe('MEMBERSHIP_EXISTS');
    // Moderators can't accept for them.
    const forced = await changeMember(owner, slug, guest, {
      status: 'active',
    }).expect(409);
    expect(forced.body.errorCode).toBe('MEMBER_STATUS_CONFLICT');

    const waiting = await http()
      .get('/api/v1/groups/mine')
      .query({ status: 'invited' })
      .set(guest.auth)
      .expect(200);
    expect(waiting.body.items.map((g: { slug: string }) => g.slug)).toEqual([
      slug,
    ]);
    expect((await join(guest, slug).expect(200)).body.status).toBe('active');
    const groupsOfGuest = await http()
      .get('/api/v1/groups/mine')
      .set(guest.auth)
      .expect(200);
    expect(groupsOfGuest.body.items).toEqual([
      expect.objectContaining({ slug, counts: { members: 2 } }),
    ]);
  });

  it('ranks roles: nobody acts on their equals or betters, and owners stay', async () => {
    const owner = await registerUser(t);
    const admin = await registerUser(t);
    const moderator = await registerUser(t);
    const member = await registerUser(t);
    const { slug } = await createGroup(owner);
    for (const person of [admin, moderator, member]) {
      await join(person, slug).expect(200);
    }

    await changeMember(member, slug, moderator, { role: 'moderator' }).expect(
      403,
    );
    await changeMember(owner, slug, admin, { role: 'admin' }).expect(200);
    await changeMember(admin, slug, moderator, { role: 'moderator' }).expect(
      200,
    );
    // Admins give roles below their own only, and don't touch owners.
    await changeMember(admin, slug, member, { role: 'admin' }).expect(403);
    await changeMember(admin, slug, owner, { role: 'member' }).expect(403);
    await changeMember(moderator, slug, admin, { status: 'banned' }).expect(
      403,
    );
    await http()
      .delete(`/api/v1/groups/${slug}/members/${owner.account.username}`)
      .set(admin.auth)
      .expect(403);

    // A moderator bans a member; the ban stays through leaving and joining.
    const banned = await changeMember(moderator, slug, member, {
      status: 'banned',
    }).expect(200);
    expect(banned.body).toMatchObject({ status: 'banned', role: 'member' });
    expect((await join(member, slug).expect(403)).body.errorCode).toBe(
      'BANNED_FROM_GROUP',
    );
    await leave(member, slug).expect(404);
    await members(member, slug, 'banned').expect(403);
    expect(names(await members(moderator, slug, 'banned').expect(200))).toEqual(
      [member.account.username],
    );
    await changeMember(owner, slug, member, { status: 'active' }).expect(409);
    // Lifting the ban removes it; then they may join again.
    await http()
      .delete(`/api/v1/groups/${slug}/members/${member.account.username}`)
      .set(moderator.auth)
      .expect(204);
    await join(member, slug).expect(200);

    // Stepping down is always allowed.
    expect(
      (await changeMember(admin, slug, admin, { role: 'member' }).expect(200))
        .body.role,
    ).toBe('member');
  });

  it('keeps an owner: the last one can neither leave nor step down', async () => {
    const owner = await registerUser(t);
    const heir = await registerUser(t);
    const { slug } = await createGroup(owner);
    await join(heir, slug).expect(200);

    const last = await leave(owner, slug).expect(409);
    expect(last.body.errorCode).toBe('LAST_OWNER');
    await changeMember(owner, slug, owner, { role: 'admin' }).expect(409);

    await changeMember(owner, slug, heir, { role: 'owner' }).expect(200);
    // Two owners stepping down at once: one of them stays.
    const results = await Promise.all([
      changeMember(owner, slug, owner, { role: 'member' }),
      changeMember(heir, slug, heir, { role: 'member' }),
    ]);
    expect(results.map((res) => res.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    const owners = (await members(owner, slug).expect(200)).body.items.filter(
      (m: { role: string }) => m.role === 'owner',
    );
    expect(owners).toHaveLength(1);

    // The one still owner can't leave; the other may.
    const [stayed, stepped] =
      owners[0].actor.username === owner.account.username
        ? [owner, heir]
        : [heir, owner];
    await leave(stayed, slug).expect(409);
    await leave(stepped, slug).expect(204);
  });

  it('logs joining and banning with ids only', async () => {
    const owner = await registerUser(t);
    const member = await registerUser(t);
    const { slug } = await createGroup(owner);
    const record = vi.spyOn(t.app.get(ActivityLog), 'record');
    await join(member, slug).expect(200);
    await changeMember(owner, slug, member, { status: 'banned' }).expect(200);
    expect(record.mock.calls).toEqual([
      [
        'group.joined',
        {
          userId: expect.any(String),
          actorId: expect.any(String),
          groupId: expect.any(String),
          targetActorId: undefined,
        },
      ],
      [
        'group.member_banned',
        {
          userId: expect.any(String),
          actorId: expect.any(String),
          groupId: expect.any(String),
          targetActorId: expect.any(String),
        },
      ],
    ]);
    vi.restoreAllMocks();
  });
});
