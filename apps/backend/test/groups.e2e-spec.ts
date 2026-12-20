import { Logger } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { ActivityLog } from '../src/common/activity-log.js';
import { Group } from '../src/groups/group.entity.js';
import { TOPIC_COUNTS_TTL_MS } from '../src/groups/groups.service.js';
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

  it('keeps the rules members agree to, as plain text', async () => {
    const owner = await registerUser(t);
    const { slug } = await createGroup(owner, {
      rules: '  1. Be kind.\n2. No ads.  ',
    });
    const view = () => http().get(`/api/v1/groups/${slug}`).set(owner.auth);
    expect((await view().expect(200)).body.rules).toBe(
      '1. Be kind.\n2. No ads.',
    );

    const edit = (rules: unknown) =>
      http().patch(`/api/v1/groups/${slug}`).set(owner.auth).send({ rules });
    await edit('x'.repeat(5001)).expect(400);
    expect((await edit('Only one rule.').expect(200)).body.rules).toBe(
      'Only one rule.',
    );
    expect((await edit('   ').expect(200)).body.rules).toBeNull();
    await createGroup(owner).then(async ({ slug: other }) => {
      const res = await http()
        .get(`/api/v1/groups/${other}`)
        .set(owner.auth)
        .expect(200);
      expect(res.body.rules).toBeNull();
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

  it('lists the topics in use, the most used first, and gives cards their colour', async () => {
    // Topics are counted at most once a minute: whatever was counted before is old now.
    t.clock.advance(TOPIC_COUNTS_TTL_MS);
    const owner = await registerUser(t);
    const [often, rare, other] = ['a', 'b', 'c'].map(
      (n) => `${n}${process.pid}x`,
    );
    await createGroup(owner, { topics: [often, rare], accent: 'beige' });
    await createGroup(owner, { topics: [often, other] });
    await createGroup(owner, { topics: [often] });

    const res = await http()
      .get('/api/v1/group-topics')
      .query({ limit: 50 })
      .expect(200);
    const mine = (res.body as { items: { topic: string }[] }).items.filter(
      (item) => [often, rare, other].includes(item.topic),
    );
    expect(mine).toEqual([
      { topic: often, groups: 3 },
      { topic: rare, groups: 1 },
      { topic: other, groups: 1 },
    ]);
    await http().get('/api/v1/group-topics').query({ limit: 0 }).expect(400);

    // The list isn't under /groups/, so `topics` stays a group's address.
    await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug: 'topics', name: 'Topics' })
      .expect(201);
    const named = await http().get('/api/v1/groups/topics').expect(200);
    expect(named.body).toMatchObject({ slug: 'topics', name: 'Topics' });

    const found = await http()
      .get('/api/v1/groups')
      .query({ topic: rare })
      .expect(200);
    expect(found.body.items).toEqual([
      expect.objectContaining({ accent: 'beige', coverPattern: 'weave' }),
    ]);
  });

  it('counts the topics at most once a minute, however many ask', async () => {
    const owner = await registerUser(t);
    const topic = `d${process.pid}x`;
    const groupsWith = async () => {
      const res = await http()
        .get('/api/v1/group-topics')
        .query({ limit: 50 })
        .expect(200);
      const items = (res.body as { items: { topic: string; groups: number }[] })
        .items;
      return items.find((item) => item.topic === topic)?.groups ?? 0;
    };
    const repository = t.app.get<Repository<Group>>(getRepositoryToken(Group));
    const query = vi.spyOn(repository, 'query');
    const counts = () =>
      query.mock.calls.filter(([sql]) => sql.includes('unnest')).length;
    // A count an earlier test made is a minute old now.
    t.clock.advance(TOPIC_COUNTS_TTL_MS);
    await createGroup(owner, { topics: [topic] });
    await createGroup(owner, { topics: [topic] });

    // Asked at once, one count answers all; within the minute, it still does.
    expect(await Promise.all([groupsWith(), groupsWith()])).toEqual([2, 2]);
    await createGroup(owner, { topics: [topic] });
    t.clock.advance(TOPIC_COUNTS_TTL_MS / 2);
    expect(await groupsWith()).toBe(2);
    expect(counts()).toBe(1);

    t.clock.advance(TOPIC_COUNTS_TTL_MS / 2);
    expect(await groupsWith()).toBe(3);
    expect(counts()).toBe(2);

    // A count that fails isn't kept: the next request counts again.
    t.clock.advance(TOPIC_COUNTS_TTL_MS);
    query.mockRejectedValueOnce(new Error('the database is down'));
    // The 500 is logged with its stack; not in this test's output.
    const quiet = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    await http().get('/api/v1/group-topics').expect(500);
    quiet.mockRestore();
    expect(await groupsWith()).toBe(3);
    vi.restoreAllMocks();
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

    // A request approved meanwhile isn't taken back as one.
    await join(petro, slug).expect(200);
    await changeMember(owner, slug, petro, { status: 'active' }).expect(200);
    await http()
      .post(`/api/v1/groups/${slug}/leave`)
      .query({ expect: 'pending' })
      .set(petro.auth)
      .expect(409)
      .expect((res) => expect(res.body.errorCode).toBe('MEMBERSHIP_CHANGED'));
    await http()
      .post(`/api/v1/groups/${slug}/leave`)
      .query({ expect: 'active' })
      .set(petro.auth)
      .expect(204);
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

  it('shows nobody below moderator a request, an invitation or a ban, even through a change that changes nothing', async () => {
    const owner = await registerUser(t);
    const member = await registerUser(t);
    const stranger = await registerUser(t);
    const asking = await registerUser(t);
    const invited = await registerUser(t);
    const banned = await registerUser(t);
    const { slug } = await createGroup(owner, { joinPolicy: 'request' });
    await join(member, slug).expect(200);
    await changeMember(owner, slug, member, { status: 'active' }).expect(200);
    await join(asking, slug).expect(200);
    await http()
      .post(`/api/v1/groups/${slug}/invitations`)
      .set(owner.auth)
      .send({ handle: invited.account.username })
      .expect(201);
    await join(banned, slug).expect(200);
    await changeMember(owner, slug, banned, { status: 'banned' }).expect(200);

    for (const by of [member, stranger]) {
      for (const target of [asking, invited, banned]) {
        for (const change of [
          { role: 'member' },
          { role: 'admin' },
          { status: 'active' },
        ]) {
          const res = await changeMember(by, slug, target, change).expect(403);
          expect(res.body).not.toHaveProperty('status');
        }
      }
    }
    // An active member's row is no secret: a change that changes nothing shows it.
    expect(
      (
        await changeMember(stranger, slug, member, { role: 'member' }).expect(
          200,
        )
      ).body,
    ).toMatchObject({ status: 'active', role: 'member' });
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

  it('hides who is in the group from all but its moderators when asked', async () => {
    const owner = await registerUser(t);
    const moderator = await registerUser(t);
    const member = await registerUser(t);
    const stranger = await registerUser(t);
    const { slug } = await createGroup(owner);
    await join(moderator, slug).expect(200);
    await join(member, slug).expect(200);
    await changeMember(owner, slug, moderator, { role: 'moderator' }).expect(
      200,
    );
    const view = async (person: Person) =>
      (await http().get(`/api/v1/groups/${slug}`).set(person.auth).expect(200))
        .body as {
        membersHidden: boolean;
        counts: { members: number };
        permissions: { seeMembers: boolean };
      };

    expect(await view(member)).toMatchObject({
      membersHidden: false,
      permissions: { seeMembers: true },
    });
    await members(stranger, slug).expect(200);
    // Only admins and owners change it.
    await http()
      .patch(`/api/v1/groups/${slug}`)
      .set(moderator.auth)
      .send({ membersHidden: true })
      .expect(403);
    await http()
      .patch(`/api/v1/groups/${slug}`)
      .set(owner.auth)
      .send({ membersHidden: true })
      .expect(200);

    // Members and strangers see how many, not who: staff included.
    for (const person of [member, stranger]) {
      const hidden = await members(person, slug).expect(403);
      expect(hidden.body.errorCode).toBe('MEMBERS_HIDDEN');
      expect(await view(person)).toMatchObject({
        membersHidden: true,
        counts: { members: 3 },
        permissions: { seeMembers: false },
      });
    }
    // Nor through a change that changes nothing, or a removal refused: the
    // answer is the same whether the person is in the group or not.
    for (const target of [moderator, stranger]) {
      const patched = await changeMember(member, slug, target, {
        status: 'active',
      }).expect(403);
      expect(patched.body.errorCode).toBe('MEMBERS_HIDDEN');
      const removed = await http()
        .delete(`/api/v1/groups/${slug}/members/${target.account.username}`)
        .set(member.auth)
        .expect(403);
      expect(removed.body.errorCode).toBe('MEMBERS_HIDDEN');
    }
    // One's own membership stays one's own: stepping down still works.
    await changeMember(moderator, slug, moderator, { role: 'member' }).expect(
      200,
    );
    await changeMember(owner, slug, moderator, { role: 'moderator' }).expect(
      200,
    );
    expect((await view(moderator)).permissions.seeMembers).toBe(true);
    expect(names(await members(moderator, slug).expect(200))).toHaveLength(3);
    expect(names(await members(owner, slug).expect(200))).toHaveLength(3);

    await http()
      .patch(`/api/v1/groups/${slug}`)
      .set(owner.auth)
      .send({ membersHidden: false })
      .expect(200);
    await members(member, slug).expect(200);
  });

  it('removes only the row the moderator saw', async () => {
    const owner = await registerUser(t);
    const member = await registerUser(t);
    const { slug } = await createGroup(owner);
    await join(member, slug).expect(200);
    const remove = (expect: string) =>
      http()
        .delete(`/api/v1/groups/${slug}/members/${member.account.username}`)
        .query({ expect })
        .set(owner.auth);
    // Banned meanwhile: a kick confirmed after doesn't lift the ban.
    await changeMember(owner, slug, member, { status: 'banned' }).expect(200);
    const kicked = await remove('active').expect(409);
    expect(kicked.body.errorCode).toBe('MEMBERSHIP_CHANGED');
    expect(names(await members(owner, slug, 'banned').expect(200))).toEqual([
      member.account.username,
    ]);
    // The ban lifted and the person back: a late unban doesn't kick them.
    await remove('banned').expect(204);
    await join(member, slug).expect(200);
    await remove('banned').expect(409);
    expect(names(await members(owner, slug).expect(200))).toContain(
      member.account.username,
    );
  });

  it('kicks a member, who may join again', async () => {
    const owner = await registerUser(t);
    const member = await registerUser(t);
    const { slug } = await createGroup(owner);
    await join(member, slug).expect(200);
    await http()
      .delete(`/api/v1/groups/${slug}/members/${member.account.username}`)
      .set(owner.auth)
      .expect(204);
    expect(names(await members(owner, slug).expect(200))).not.toContain(
      member.account.username,
    );
    await join(member, slug).expect(200);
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
  describe('hidden from search', () => {
    const hide = (by: Person, slug: string, hiddenFromSearch = true) =>
      http()
        .patch(`/api/v1/groups/${slug}`)
        .set(by.auth)
        .send({ hiddenFromSearch });
    const found = async (by: Person | null, query: Record<string, string>) => {
      const req = http()
        .get('/api/v1/groups')
        .query({ limit: 50, ...query });
      const res = await (by ? req.set(by.auth) : req).expect(200);
      return (res.body as { items: { slug: string }[] }).items.map(
        (g) => g.slug,
      );
    };
    const topicCount = async (topic: string) => {
      t.clock.advance(TOPIC_COUNTS_TTL_MS);
      const res = await http()
        .get('/api/v1/group-topics')
        .query({ limit: 50 })
        .expect(200);
      return (
        (res.body as { items: { topic: string; groups: number }[] }).items.find(
          (item) => item.topic === topic,
        )?.groups ?? 0
      );
    };

    it('is off for a new group, and only admins and owners turn it on', async () => {
      const owner = await registerUser(t);
      const moderator = await registerUser(t);
      const { slug } = await createGroup(owner);
      await join(moderator, slug).expect(200);
      await changeMember(owner, slug, moderator, { role: 'moderator' }).expect(
        200,
      );
      const view = async () =>
        (await http().get(`/api/v1/groups/${slug}`).set(owner.auth).expect(200))
          .body as { hiddenFromSearch: boolean };
      expect((await view()).hiddenFromSearch).toBe(false);
      await hide(moderator, slug).expect(403);
      expect((await hide(owner, slug).expect(200)).body.hiddenFromSearch).toBe(
        true,
      );
      expect((await view()).hiddenFromSearch).toBe(true);
      await hide(owner, slug, false).expect(200);
      expect((await view()).hiddenFromSearch).toBe(false);
    });

    it('takes a hidden group out of every listing, for its members too', async () => {
      const owner = await registerUser(t);
      const member = await registerUser(t);
      const stranger = await registerUser(t);
      const topic = `h${process.pid}x`;
      const { slug } = await createGroup(owner, {
        name: `Hidden ${topic}`,
        topics: [topic],
      });
      await join(member, slug).expect(200);
      expect(await found(stranger, { query: topic })).toEqual([slug]);
      expect(await topicCount(topic)).toBe(1);

      await hide(owner, slug).expect(200);
      for (const by of [owner, member, stranger, null]) {
        expect(await found(by, {})).not.toContain(slug);
        expect(await found(by, { query: topic })).toEqual([]);
        expect(await found(by, { query: slug })).toEqual([]);
        expect(await found(by, { topic })).toEqual([]);
      }
      expect(await topicCount(topic)).toBe(0);

      // Its members still have it among theirs.
      const mine = await http()
        .get('/api/v1/groups/mine')
        .set(member.auth)
        .expect(200);
      expect(
        (mine.body as { items: { slug: string }[] }).items.map((g) => g.slug),
      ).toContain(slug);

      // Shown again once it stops hiding.
      await hide(owner, slug, false).expect(200);
      expect(await found(stranger, { topic })).toEqual([slug]);
      expect(await topicCount(topic)).toBe(1);
    });

    it('still opens by its address, and takes requests and invitations', async () => {
      const owner = await registerUser(t);
      const asker = await registerUser(t);
      const guest = await registerUser(t);
      const { slug, handle } = await createGroup(owner, {
        joinPolicy: 'request',
      });
      await hide(owner, slug).expect(200);
      await http().get(`/api/v1/groups/${slug}`).set(asker.auth).expect(200);
      await http().get(`/api/v1/groups/${slug}`).expect(200);
      const byAddress = await http()
        .get('/api/v1/search/address')
        .query({ address: handle })
        .set(asker.auth)
        .expect(200);
      expect(byAddress.body.actor.username).toBe(slug);
      expect((await join(asker, slug).expect(200)).body.status).toBe('pending');
      await http()
        .post(`/api/v1/groups/${slug}/invitations`)
        .set(owner.auth)
        .send({ handle: guest.account.username })
        .expect(201);
    });

    it('keeps its posts out of post search for anyone but its members', async () => {
      const owner = await registerUser(t);
      const member = await registerUser(t);
      const stranger = await registerUser(t);
      const word = `hiddenword${process.pid}`;
      const { slug } = await createGroup(owner);
      await join(member, slug).expect(200);
      await http()
        .post(`/api/v1/walls/${slug}/posts`)
        .set(owner.auth)
        .send({ content: `A public ${word}` })
        .expect(201);
      const search = async (by: Person) =>
        (
          (
            await http()
              .get('/api/v1/search/posts')
              .query({ q: word })
              .set(by.auth)
              .expect(200)
          ).body as { items: unknown[] }
        ).items.length;
      expect(await search(stranger)).toBe(1);

      await hide(owner, slug).expect(200);
      expect(await search(stranger)).toBe(0);
      expect(await search(member)).toBe(1);
      expect(await search(owner)).toBe(1);
      // The post itself still opens for whoever may read it.
      await http()
        .get(`/api/v1/walls/${slug}/posts`)
        .set(stranger.auth)
        .expect(200);
    });
  });

  describe('walls', () => {
    const post = (
      by: Person | null,
      wall: string,
      content: string,
      visibility?: string,
    ) => {
      const req = http().post(`/api/v1/walls/${wall}/posts`);
      if (by) req.set(by.auth);
      return req.send({ content, ...(visibility && { visibility }) });
    };
    const texts = (res: { body: { items: { text: string }[] } }) =>
      res.body.items.map((p) => p.text);

    it('lets members post: create, join, post, leave', async () => {
      const owner = await registerUser(t);
      const ivan = await registerUser(t);
      const { slug } = await createGroup(owner);

      const outside = await post(ivan, slug, 'Before joining').expect(403);
      expect(outside.body.errorCode).toBe('NOT_A_MEMBER');
      await post(null, slug, 'Guest').expect(401);

      await join(ivan, slug).expect(200);
      const created = await post(ivan, `@${slug}`, 'Привіт, групо!').expect(
        201,
      );
      // "Ivan → on the group's wall"
      expect(created.body).toMatchObject({
        author: { type: 'person', username: ivan.account.username },
        wall: { type: 'group', username: slug, handle: expect.any(String) },
        permissions: { edit: true, delete: true },
      });
      expect(
        texts(await http().get(`/api/v1/walls/${slug}/posts`).expect(200)),
      ).toEqual(['Привіт, групо!']);
      expect(
        (await http().get(`/api/v1/groups/${slug}`).expect(200)).body.counts,
      ).toEqual({ members: 2, posts: 1 });

      await leave(ivan, slug).expect(204);
      const left = await post(ivan, slug, 'After leaving').expect(403);
      expect(left.body.errorCode).toBe('NOT_A_MEMBER');
      // What they wrote stays theirs to change.
      await http()
        .patch(`/api/v1/posts/${created.body.id}`)
        .set(ivan.auth)
        .send({ content: 'Edited after leaving' })
        .expect(200);

      const missing = await http()
        .get('/api/v1/walls/nobody_by_that_name/posts')
        .expect(404);
      expect(missing.body.errorCode).toBe('WALL_NOT_FOUND');
    });

    it('keeps requests and plain members off an admins-only or closed wall', async () => {
      const owner = await registerUser(t);
      const member = await registerUser(t);
      const { slug } = await createGroup(owner, { joinPolicy: 'request' });

      await join(member, slug).expect(200);
      const pending = await post(member, slug, 'Still pending').expect(403);
      expect(pending.body.errorCode).toBe('NOT_A_MEMBER');
      await changeMember(owner, slug, member, { status: 'active' }).expect(200);
      await post(member, slug, 'Approved').expect(201);

      await http()
        .patch(`/api/v1/groups/${slug}`)
        .set(owner.auth)
        .send({ postPolicy: 'admins' })
        .expect(200);
      const notAdmin = await post(member, slug, 'Members can’t').expect(403);
      expect(notAdmin.body.errorCode).toBe('WALL_CLOSED');
      await post(owner, slug, 'Owners can').expect(201);
      await changeMember(owner, slug, member, { role: 'admin' }).expect(200);
      await post(member, slug, 'Admins can').expect(201);
    });

    it('lets moderators delete others’ posts, but not edit them', async () => {
      const owner = await registerUser(t);
      const moderator = await registerUser(t);
      const author = await registerUser(t);
      const member = await registerUser(t);
      const { slug } = await createGroup(owner);
      for (const person of [moderator, author, member]) {
        await join(person, slug).expect(200);
      }
      await changeMember(owner, slug, moderator, {
        role: 'moderator',
      }).expect(200);
      const { id } = (await post(author, slug, 'Spam?').expect(201)).body;

      const seen = await http()
        .get(`/api/v1/posts/${id}`)
        .set(moderator.auth)
        .expect(200);
      expect(seen.body.permissions).toEqual({
        edit: false,
        delete: true,
        comment: true,
        share: true,
        pin: false,
      });
      const page = await http()
        .get(`/api/v1/walls/${slug}/posts`)
        .set(member.auth)
        .expect(200);
      expect(page.body.items[0].permissions).toEqual({
        edit: false,
        delete: false,
        comment: true,
        share: true,
        pin: false,
      });

      await http()
        .patch(`/api/v1/posts/${id}`)
        .set(moderator.auth)
        .send({ content: 'Rewritten' })
        .expect(403);
      await http().delete(`/api/v1/posts/${id}`).set(member.auth).expect(403);
      await http()
        .delete(`/api/v1/posts/${id}`)
        .set(moderator.auth)
        .expect(204);
      await http().get(`/api/v1/posts/${id}`).expect(404);
    });

    it('shows followers-only posts to members only', async () => {
      const owner = await registerUser(t);
      const member = await registerUser(t);
      const outsider = await registerUser(t);
      const { slug } = await createGroup(owner);
      await join(member, slug).expect(200);
      const open = (await post(owner, slug, 'For everyone').expect(201)).body;
      const inner = (
        await post(owner, slug, 'Members only', 'followers').expect(201)
      ).body;

      await http().get(`/api/v1/posts/${inner.id}`).expect(404);
      await http()
        .get(`/api/v1/posts/${inner.id}`)
        .set(outsider.auth)
        .expect(404);
      await http()
        .get(`/api/v1/posts/${inner.id}`)
        .set(member.auth)
        .expect(200);

      const wall = `/api/v1/walls/${slug}/posts`;
      expect(
        texts(await http().get(wall).set(outsider.auth).expect(200)),
      ).toEqual([open.text]);
      expect(
        texts(await http().get(wall).set(member.auth).expect(200)),
      ).toEqual([inner.text, open.text]);
      const counted = async (viewer?: Person) => {
        const req = http().get(`/api/v1/groups/${slug}`);
        if (viewer) req.set(viewer.auth);
        return (await req.expect(200)).body.counts.posts;
      };
      expect(await counted()).toBe(1);
      expect(await counted(member)).toBe(2);
    });

    it('builds the feed from the user’s wall and their groups', async () => {
      const me = await registerUser(t);
      const owner = await registerUser(t);
      const mine = await createGroup(owner);
      const other = await createGroup(owner);
      const left = await createGroup(owner);
      await join(me, mine.slug).expect(200);
      await join(me, left.slug).expect(200);

      await post(me, 'me', 'My wall').expect(201);
      await post(owner, mine.slug, 'In my group').expect(201);
      await post(owner, mine.slug, 'Stays on the wall', 'wall_only').expect(
        201,
      );
      await post(owner, mine.slug, 'For members', 'followers').expect(201);
      await post(owner, other.slug, 'Not my group').expect(201);
      await post(owner, left.slug, 'Group I left').expect(201);
      await leave(me, left.slug).expect(204);

      const feed = await http().get('/api/v1/feed').set(me.auth).expect(200);
      expect(texts(feed)).toEqual(['For members', 'In my group', 'My wall']);
      expect(feed.body.items[1].wall).toMatchObject({
        type: 'group',
        username: mine.slug,
      });
    });

    it('leaves groups out of the feed until the membership is active', async () => {
      const me = await registerUser(t);
      const owner = await registerUser(t);
      const asked = await createGroup(owner, { joinPolicy: 'request' });
      const inviting = await createGroup(owner, { joinPolicy: 'invite' });
      const banning = await createGroup(owner);
      await join(me, asked.slug).expect(200);
      await http()
        .post(`/api/v1/groups/${inviting.slug}/invitations`)
        .set(owner.auth)
        .send({ handle: me.account.username })
        .expect(201);
      await join(me, banning.slug).expect(200);
      await changeMember(owner, banning.slug, me, { status: 'banned' }).expect(
        200,
      );

      await post(owner, asked.slug, 'Asked').expect(201);
      await post(owner, inviting.slug, 'Invited').expect(201);
      await post(owner, banning.slug, 'Banned').expect(201);
      await post(me, 'me', 'My wall').expect(201);

      expect(
        texts(await http().get('/api/v1/feed').set(me.auth).expect(200)),
      ).toEqual(['My wall']);
    });
  });
});
