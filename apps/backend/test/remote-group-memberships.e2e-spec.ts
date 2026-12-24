import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { ActorsService } from '../src/actors/actors.service.js';
import { newId } from '../src/common/ids.js';
import { RemoteGroupMemberships } from '../src/federation/remote-group-memberships.js';
import { RemotePosts } from '../src/federation/remote-posts.js';
import { GroupMember } from '../src/groups/group-member.entity.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { actorUri, deliver, until } from './support/remote-friends.js';
import { RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;
const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';

/**
 * This server as the server of members of a group on another Pletyvo
 * server (B's side): what the group's server tells it of their membership,
 * and the group's posts it keeps for them.
 */
describe('Memberships in groups of other servers (e2e)', () => {
  let t: TestApp;
  let a: RemoteServer;
  let groups = 0;

  beforeAll(async () => {
    t = await createTestApp();
    a = await RemoteServer.start();
    a.speaksPletyvo();
    a.serve(
      '/users/ivan',
      a.personAt('/users/ivan', { preferredUsername: 'ivan', name: 'Іван' }),
    );
  });

  afterAll(async () => {
    await a.stop();
    await t.app.close();
  });

  const http = () => t.http();
  const memberships = () =>
    t.app.get<Repository<GroupMember>>(getRepositoryToken(GroupMember));

  /** A group on the other server: its actor, served there, signing with its own key id. */
  const remoteGroup = () => {
    const slug = `kino${++groups}`;
    const path = `/groups/${slug}`;
    const id = `${a.origin}${path}`;
    a.serve(
      path,
      a.personAt(path, {
        type: 'Group',
        preferredUsername: slug,
        name: `Кіноклуб ${groups}`,
        followers: `${id}/followers`,
      }),
    );
    return { id, keyId: `${id}#main-key`, members: `${id}/members` };
  };
  const inboxOf = (person: Person) => `/users/${person.account.username}/inbox`;
  const activity = (type: string, actor: string, fields: object) => ({
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${actor}#${type.toLowerCase()}s/${Math.random()}`,
    type,
    actor,
    ...fields,
  });
  const invite = async (
    group: ReturnType<typeof remoteGroup>,
    person: Person,
  ) =>
    deliver(
      t,
      a,
      inboxOf(person),
      activity('Invite', group.id, {
        object: group.id,
        target: actorUri(t, person),
      }),
      group.keyId,
    );
  const copyOf = async (group: { id: string }, person: Person) => {
    const actors = t.app.get(ActorsService);
    const actor = await actors.findRemote(group.id);
    const local = await actors.findLocal(person.account.username);
    if (!actor || !local) return null;
    return memberships().findOneBy({
      groupActorId: actor.id,
      memberActorId: local.id,
    });
  };
  const notificationsOf = async (person: Person) =>
    (
      (await http().get('/api/v1/notifications').set(person.auth).expect(200))
        .body as { items: { type: string; group: { url: string } | null }[] }
    ).items;
  /** Makes `person` an active member, as an accepted invitation would. */
  const memberOf = async (
    group: ReturnType<typeof remoteGroup>,
    person: Person,
  ) => {
    expect(await invite(group, person)).toBe(202);
    await until(async () => (await copyOf(group, person)) !== null);
    const copy = (await copyOf(group, person))!;
    await memberships().update(
      { id: copy.id },
      { status: 'active', joinedAt: new Date() },
    );
  };
  const note = (
    id: string,
    group: ReturnType<typeof remoteGroup>,
    content: string,
    forMembers: boolean,
  ) => ({
    id,
    type: 'Note',
    attributedTo: `${a.origin}/users/ivan`,
    content: `<p>${content}</p>`,
    published: new Date().toISOString(),
    to: forMembers ? [group.members] : [PUBLIC],
    cc: [group.id],
  });
  const post = async (
    group: ReturnType<typeof remoteGroup>,
    to: Person,
    content: string,
    forMembers = true,
  ) => {
    const id = `${a.origin}/posts/${newId()}`;
    const status = await deliver(
      t,
      a,
      inboxOf(to),
      activity('Create', `${a.origin}/users/ivan`, {
        object: note(id, group, content, forMembers),
      }),
      `${a.origin}/users/ivan#main-key`,
    );
    expect(status).toBe(202);
    return id;
  };
  const feedOf = async (person: Person) =>
    (
      (await http().get('/api/v1/feed').set(person.auth).expect(200)).body as {
        items: {
          id: string;
          url: string;
          content: string;
          visibility: string;
          wall: { url: string };
        }[];
      }
    ).items;
  const storedId = async (person: Person, uri: string) =>
    (await feedOf(person)).find((p) => p.url === uri)?.id;
  /**
   * Delivers `sent` to `person`'s inbox (signed with `keyId`) and waits
   * until the inbox handler `method` of `service` is done with it, whatever
   * it did: Fedify runs queued activities in no set order, so nothing else
   * says it is done.
   */
  const handled = async <S extends object>(
    service: S,
    method: keyof S & string,
    person: Person,
    sent: { id: string },
    keyId: string,
    from: RemoteServer = a,
  ) => {
    const handler = service[method] as (...args: unknown[]) => Promise<unknown>;
    let done!: () => void;
    const finished = new Promise<void>((resolve) => (done = resolve));
    const spy = vi
      .spyOn(service as Record<string, typeof handler>, method)
      .mockImplementation(async (...args: unknown[]) => {
        try {
          return await handler.apply(service, args);
        } finally {
          if ((args[1] as { id?: URL | null })?.id?.href === sent.id) done();
        }
      });
    try {
      expect(await deliver(t, from, inboxOf(person), sent, keyId)).toBe(202);
      await finished;
    } finally {
      spy.mockRestore();
    }
  };

  describe('membership', () => {
    it('keeps an invitation, and tells the person', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      expect(await invite(group, olena)).toBe(202);
      await until(async () => (await copyOf(group, olena)) !== null);
      expect(await copyOf(group, olena)).toMatchObject({
        status: 'invited',
        role: 'member',
      });
      await until(async () =>
        (await notificationsOf(olena)).some((n) => n.type === 'group_invite'),
      );
      const [told] = (await notificationsOf(olena)).filter(
        (n) => n.type === 'group_invite',
      );
      expect(told.group?.url).toBe(group.id);
    });

    it('takes no invitation that its group did not sign', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      // Signed by another actor of that server: refused as it comes.
      expect(
        await deliver(
          t,
          a,
          inboxOf(olena),
          activity('Invite', group.id, {
            object: group.id,
            target: actorUri(t, olena),
          }),
        ),
      ).toBe(401);
      expect(await copyOf(group, olena)).toBeNull();
    });

    it('takes no invitation from a server that takes no group members', async () => {
      const other = await RemoteServer.start();
      try {
        other.speaksPletyvo({ groupMembers: false });
        const path = '/groups/elsewhere';
        const id = `${other.origin}${path}`;
        other.serve(
          path,
          other.personAt(path, {
            type: 'Group',
            preferredUsername: 'elsewhere',
          }),
        );
        const olena = await registerUser(t);
        await handled(
          t.app.get(RemoteGroupMemberships),
          'invited',
          olena,
          activity('Invite', id, { object: id, target: actorUri(t, olena) }),
          `${id}#main-key`,
          other,
        );
        expect(await copyOf({ id }, olena)).toBeNull();
      } finally {
        await other.stop();
      }
    });

    it('changes nothing for someone already a member', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      await memberOf(group, olena);
      await handled(
        t.app.get(RemoteGroupMemberships),
        'invited',
        olena,
        activity('Invite', group.id, {
          object: group.id,
          target: actorUri(t, olena),
        }),
        group.keyId,
      );
      expect((await copyOf(group, olena))?.status).toBe('active');
    });

    it('lets an approved request in, and tells the person', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      // Asked through this server (RemoteGroupsService) earlier.
      await memberOf(group, olena);
      const copy = (await copyOf(group, olena))!;
      await memberships().update(
        { id: copy.id },
        { status: 'pending', joinedAt: null },
      );
      expect(
        await deliver(
          t,
          a,
          inboxOf(olena),
          activity('Accept', group.id, {
            object: {
              type: 'Join',
              actor: actorUri(t, olena),
              object: group.id,
            },
          }),
          group.keyId,
        ),
      ).toBe(202);
      await until(
        async () => (await copyOf(group, olena))?.status === 'active',
      );
      await until(async () =>
        (await notificationsOf(olena)).some(
          (n) => n.type === 'group_join_approved',
        ),
      );
    });

    it('lets nobody in by an Accept for a request never made', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      await handled(
        t.app.get(RemoteGroupMemberships),
        'accepted',
        olena,
        activity('Accept', group.id, {
          object: { type: 'Join', actor: actorUri(t, olena), object: group.id },
        }),
        group.keyId,
      );
      expect(await copyOf(group, olena)).toBeNull();
    });

    it('forgets an invitation taken back, and its notification', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      expect(await invite(group, olena)).toBe(202);
      await until(async () => (await copyOf(group, olena)) !== null);
      await until(async () =>
        (await notificationsOf(olena)).some((n) => n.type === 'group_invite'),
      );
      await deliver(
        t,
        a,
        inboxOf(olena),
        activity('Reject', group.id, {
          object: {
            type: 'Invite',
            actor: group.id,
            object: group.id,
            target: actorUri(t, olena),
          },
        }),
        group.keyId,
      );
      await until(async () => (await copyOf(group, olena)) === null);
      await until(
        async () =>
          !(await notificationsOf(olena)).some(
            (n) => n.type === 'group_invite',
          ),
      );
    });

    it('forgets a removed member, and the posts for members once nobody here is one', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      const taras = await registerUser(t);
      await memberOf(group, olena);
      await memberOf(group, taras);
      const closed = await post(group, olena, 'Members only');
      const open = await post(group, olena, 'For everyone', false);
      await until(async () => (await storedId(olena, closed)) !== undefined);
      await until(async () => (await storedId(olena, open)) !== undefined);
      const remove = (person: Person) =>
        deliver(
          t,
          a,
          inboxOf(person),
          activity('Remove', group.id, {
            object: actorUri(t, person),
            target: group.id,
          }),
          group.keyId,
        );

      expect(await remove(olena)).toBe(202);
      await until(async () => (await copyOf(group, olena)) === null);
      // Taras is still a member: the post for members stays, for him.
      expect(await storedId(taras, closed)).toBeDefined();
      expect(await storedId(olena, closed)).toBeUndefined();

      expect(await remove(taras)).toBe(202);
      await until(async () => (await copyOf(group, taras)) === null);
      // A deleted post keeps an empty row (deletePost()); the cleanup comes
      // after the membership goes.
      const live = () =>
        memberships().manager.query(
          `SELECT visibility FROM posts WHERE uri = ANY($1) AND deleted_at IS NULL`,
          [[closed, open]],
        );
      await until(async () => (await live()).length === 1);
      expect(await live()).toEqual([{ visibility: 'public' }]);
      expect(await storedId(taras, closed)).toBeUndefined();
    });
  });

  describe('membership ids', () => {
    type Group = ReturnType<typeof remoteGroup>;
    const ref = (group: Group, id: string, revision?: number) =>
      `${group.id}#memberships/${id}${revision === undefined ? '' : `/${revision}`}`;
    const invited = (group: Group, person: Person, id: string) =>
      handled(
        t.app.get(RemoteGroupMemberships),
        'invited',
        person,
        activity('Invite', group.id, {
          object: group.id,
          target: actorUri(t, person),
          instrument: ref(group, id, 0),
        }),
        group.keyId,
      );
    const removed = (group: Group, person: Person, id?: string) =>
      handled(
        t.app.get(RemoteGroupMemberships),
        'removed',
        person,
        activity('Remove', group.id, {
          object: actorUri(t, person),
          target: group.id,
          ...(id && { instrument: ref(group, id) }),
        }),
        group.keyId,
      );
    const ids = () => [newId(), newId()].sort();

    it('keeps the id an invitation names', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      const [id] = ids();
      await invited(group, olena, id);
      expect(await copyOf(group, olena)).toMatchObject({
        originId: id,
        revision: 0,
        status: 'invited',
      });
    });

    it('keeps a newer membership when the Remove of an earlier one comes again', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      const [first, second] = ids();
      await invited(group, olena, first);
      await removed(group, olena, first);
      expect(await copyOf(group, olena)).toBeNull();
      await invited(group, olena, second);
      await removed(group, olena, first);
      expect(await copyOf(group, olena)).toMatchObject({ originId: second });
      await removed(group, olena, second);
      expect(await copyOf(group, olena)).toBeNull();
    });

    it('brings back no membership that ended, by an Invite that comes late', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      const [first] = ids();
      await removed(group, olena, first);
      await invited(group, olena, first);
      expect(await copyOf(group, olena)).toBeNull();
    });

    it('puts a new invitation in place of a membership whose Remove was lost, and tells of it', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      const [first, second] = ids();
      await invited(group, olena, first);
      const before = (await copyOf(group, olena))!;
      await memberships().update(
        { id: before.id },
        { status: 'active', joinedAt: new Date(), revision: 1 },
      );
      await invited(group, olena, second);
      const after = (await copyOf(group, olena))!;
      expect(after).toMatchObject({ originId: second, status: 'invited' });
      expect(after.id).not.toBe(before.id);
      await until(
        async () =>
          (await notificationsOf(olena)).filter(
            (n) => n.type === 'group_invite',
          ).length > 0,
      );
    });

    it('still ends a copy kept before there were ids', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      await memberOf(group, olena);
      expect((await copyOf(group, olena))?.originId).toBeNull();
      await removed(group, olena, newId());
      expect(await copyOf(group, olena)).toBeNull();
    });

    it('takes a Remove without an id, of an older server, as before', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      await invited(group, olena, newId());
      await removed(group, olena);
      expect(await copyOf(group, olena)).toBeNull();
    });
  });

  describe('ending and approving, for everyone here', () => {
    const removeOf = (group: ReturnType<typeof remoteGroup>, person: Person) =>
      deliver(
        t,
        a,
        inboxOf(person),
        activity('Remove', group.id, {
          object: actorUri(t, person),
          target: group.id,
        }),
        group.keyId,
      );
    const live = (uri: string) =>
      memberships().manager.query(
        `SELECT 1 FROM posts WHERE uri = $1 AND deleted_at IS NULL`,
        [uri],
      );

    it('ends the membership of someone who shows their profile to people here only', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      await memberOf(group, olena);
      await http()
        .patch('/api/v1/profiles/me/settings')
        .set(olena.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);
      expect(await removeOf(group, olena)).toBe(202);
      await until(async () => (await copyOf(group, olena)) === null);
    });

    it('takes a Delete of a post for members forgotten here as its deletion now', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      await memberOf(group, olena);
      const closed = await post(group, olena, 'Forgotten, then deleted');
      await until(async () => (await storedId(olena, closed)) !== undefined);
      expect(await removeOf(group, olena)).toBe(202);
      await until(async () => (await live(closed)).length === 0);
      const deletedAt = async () =>
        (
          (await memberships().manager.query(
            `SELECT deleted_at FROM posts WHERE uri = $1`,
            [closed],
          )) as { deleted_at: Date }[]
        )[0].deleted_at.getTime();
      const forgotten = await deletedAt();
      expect(
        await deliver(
          t,
          a,
          inboxOf(olena),
          activity('Delete', `${a.origin}/users/ivan`, { object: closed }),
          `${a.origin}/users/ivan#main-key`,
        ),
      ).toBe(202);
      await until(async () => (await deletedAt()) > forgotten);
    });

    it('forgets the posts for members on a Remove of a membership already gone here', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      await memberOf(group, olena);
      const closed = await post(group, olena, 'Members only');
      await until(async () => (await storedId(olena, closed)) !== undefined);
      // Stopped after the membership went, before its posts did.
      await memberships().delete({ id: (await copyOf(group, olena))!.id });
      expect(await removeOf(group, olena)).toBe(202);
      await until(async () => (await live(closed)).length === 0);
    });

    it('keeps the group’s latest posts for a person once their request is approved', async () => {
      const group = remoteGroup();
      const slug = group.id.split('/').pop()!;
      const olena = await registerUser(t);
      await memberOf(group, olena);
      const copy = (await copyOf(group, olena))!;
      await memberships().update(
        { id: copy.id },
        { status: 'pending', joinedAt: null },
      );
      const earlier = `${a.origin}/posts/${newId()}`;
      a.serveWith(`/group-members-api/groups/${slug}/posts`, () => ({
        items: [
          {
            uri: earlier,
            author: {
              uri: `${a.origin}/users/ivan`,
              handle: `@ivan@${new URL(a.origin).host}`,
              name: 'Іван',
              type: 'person',
            },
            contentHtml: '<p>Written before she was in</p>',
            media: [],
            visibility: 'members',
            pinned: false,
            createdAt: new Date(Date.now() - 60_000).toISOString(),
            editedAt: null,
          },
        ],
        nextCursor: null,
      }));
      expect(
        await deliver(
          t,
          a,
          inboxOf(olena),
          activity('Accept', group.id, {
            object: {
              type: 'Join',
              actor: actorUri(t, olena),
              object: group.id,
            },
          }),
          group.keyId,
        ),
      ).toBe(202);
      await until(async () => (await storedId(olena, earlier)) !== undefined);
    });
  });

  describe('the group’s posts', () => {
    it('keeps a post for members on the group’s wall, for its members here alone', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      const stranger = await registerUser(t);
      await memberOf(group, olena);
      const uri = await post(group, olena, 'Members only');
      await until(async () => (await storedId(olena, uri)) !== undefined);
      const [stored] = (await feedOf(olena)).filter((p) => p.url === uri);
      expect(stored).toMatchObject({
        visibility: 'followers',
        wall: { url: group.id },
      });
      expect(stored.content).toContain('Members only');
      await http()
        .get(`/api/v1/posts/${stored.id}`)
        .set(olena.auth)
        .expect(200);
      await http()
        .get(`/api/v1/posts/${stored.id}`)
        .set(stranger.auth)
        .expect(404);
    });

    it('keeps a public post of the group without anyone here following its author', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      await memberOf(group, olena);
      const uri = await post(group, olena, 'Public news', false);
      await until(async () => (await storedId(olena, uri)) !== undefined);
      expect((await feedOf(olena)).find((p) => p.url === uri)?.visibility).toBe(
        'public',
      );
    });

    it('takes no post of a group nobody here is a member of', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      const uri = `${a.origin}/posts/${newId()}`;
      await handled(
        t.app.get(RemotePosts),
        'created',
        olena,
        activity('Create', `${a.origin}/users/ivan`, {
          object: note(uri, group, 'Nobody here', true),
        }),
        `${a.origin}/users/ivan#main-key`,
      );
      const rows = await memberships().manager.query(
        `SELECT id FROM posts WHERE uri = $1`,
        [uri],
      );
      expect(rows).toEqual([]);
    });

    it('takes no post for members of a group on another server than its author’s', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      await memberOf(group, olena);
      const elsewhere = {
        id: 'https://elsewhere.example/groups/kino',
        keyId: '',
        members: 'https://elsewhere.example/groups/kino/members',
      };
      const id = `${a.origin}/posts/${newId()}`;
      await handled(
        t.app.get(RemotePosts),
        'created',
        olena,
        activity('Create', `${a.origin}/users/ivan`, {
          object: note(id, elsewhere, 'Not theirs', true),
        }),
        `${a.origin}/users/ivan#main-key`,
      );
      expect(
        await memberships().manager.query(
          `SELECT id FROM posts WHERE uri = $1`,
          [id],
        ),
      ).toEqual([]);
    });

    describe('of a member on a third server, sent by the group', () => {
      let c: RemoteServer;
      beforeAll(async () => {
        c = await RemoteServer.start();
        c.speaksPletyvo();
      });
      afterAll(() => c.stop());

      type Group = ReturnType<typeof remoteGroup>;
      const byGroup = (
        group: Group,
        method: 'created' | 'updated' | 'deleted',
        to: Person,
        object: object | string,
        actor = group.id,
        keyId = group.keyId,
      ) =>
        handled(
          t.app.get(RemotePosts),
          method,
          to,
          activity(
            { created: 'Create', updated: 'Update', deleted: 'Delete' }[method],
            actor,
            { object },
          ),
          keyId,
        );
      const theirs = (
        group: Group,
        content: string,
        forMembers = true,
        author = c.actorId,
      ) => ({
        ...note(`${a.origin}/posts/${newId()}`, group, content, forMembers),
        attributedTo: author,
      });
      const live = async (uri: string) =>
        (
          (await memberships().manager.query(
            `SELECT p.content_source AS words, a.uri AS author FROM posts p
              JOIN actors a ON a.id = p.author_actor_id
              WHERE p.uri = $1 AND p.deleted_at IS NULL`,
            [uri],
          )) as { words: string; author: string }[]
        )[0];

      it('keeps it, follows its edit and its deletion', async () => {
        for (const forMembers of [true, false]) {
          const group = remoteGroup();
          const olena = await registerUser(t);
          await memberOf(group, olena);
          const sent = theirs(group, 'Before', forMembers);
          await byGroup(group, 'created', olena, sent);
          expect(await live(sent.id)).toEqual({
            words: 'Before',
            author: c.actorId,
          });
          expect(await storedId(olena, sent.id)).toBeDefined();
          await byGroup(group, 'updated', olena, {
            ...sent,
            content: '<p>After</p>',
            updated: new Date(Date.now() + 1000).toISOString(),
          });
          expect((await live(sent.id)).words).toBe('After');
          await byGroup(group, 'deleted', olena, sent.id);
          expect(await live(sent.id)).toBeUndefined();
        }
      });

      it('takes no word of a group for its own people, for people here, or on another wall', async () => {
        const group = remoteGroup();
        const other = remoteGroup();
        const olena = await registerUser(t);
        await memberOf(group, olena);
        await memberOf(other, olena);
        for (const forged of [
          theirs(group, 'x', true, `${a.origin}/users/ivan`),
          theirs(group, 'x', true, actorUri(t, olena)),
          theirs(other, 'x'),
        ]) {
          await byGroup(group, 'created', olena, forged);
          expect(await live(forged.id)).toBeUndefined();
        }
        // Nor of a person for someone else.
        const forged = theirs(group, 'x');
        await byGroup(
          group,
          'created',
          olena,
          forged,
          `${a.origin}/users/ivan`,
          `${a.origin}/users/ivan#main-key`,
        );
        expect(await live(forged.id)).toBeUndefined();
      });

      it('changes nothing in the group’s name on another group’s wall', async () => {
        const group = remoteGroup();
        const other = remoteGroup();
        const olena = await registerUser(t);
        await memberOf(group, olena);
        const sent = theirs(group, 'Before');
        await byGroup(group, 'created', olena, sent);
        await byGroup(other, 'updated', olena, {
          ...sent,
          content: '<p>After</p>',
          updated: new Date(Date.now() + 1000).toISOString(),
        });
        await byGroup(other, 'deleted', olena, sent.id);
        expect((await live(sent.id)).words).toBe('Before');
      });

      it('takes nothing when nobody here is a member', async () => {
        const group = remoteGroup();
        const sent = theirs(group, 'Before', false);
        await byGroup(group, 'created', await registerUser(t), sent);
        expect(await live(sent.id)).toBeUndefined();
      });

      it('lets the group delete what someone here wrote there, never change it', async () => {
        const group = remoteGroup();
        const olena = await registerUser(t);
        await memberOf(group, olena);
        const sent = theirs(group, 'Mine');
        await byGroup(group, 'created', olena, sent);
        // As if she had written it from here.
        await memberships().manager.query(
          `UPDATE posts SET author_actor_id = (SELECT id FROM actors WHERE uri = $2 OR username = $3 AND domain IS NULL LIMIT 1) WHERE uri = $1`,
          [sent.id, actorUri(t, olena), olena.account.username],
        );
        await byGroup(group, 'updated', olena, {
          ...sent,
          attributedTo: actorUri(t, olena),
          content: '<p>Not mine</p>',
          updated: new Date(Date.now() + 1000).toISOString(),
        });
        expect((await live(sent.id)).words).toBe('Mine');
        await byGroup(group, 'deleted', olena, sent.id);
        expect(await live(sent.id)).toBeUndefined();
      });
    });

    it('takes edits and deletions of a post for members', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      await memberOf(group, olena);
      const uri = await post(group, olena, 'Before');
      await until(async () => (await storedId(olena, uri)) !== undefined);
      const edited = {
        ...note(uri, group, 'After', true),
        updated: new Date(Date.now() + 1000).toISOString(),
      };
      expect(
        await deliver(
          t,
          a,
          inboxOf(olena),
          activity('Update', `${a.origin}/users/ivan`, { object: edited }),
          `${a.origin}/users/ivan#main-key`,
        ),
      ).toBe(202);
      await until(async () =>
        (
          (await feedOf(olena)).find((p) => p.url === uri)?.content ?? ''
        ).includes('After'),
      );
      expect(
        await deliver(
          t,
          a,
          inboxOf(olena),
          activity('Delete', `${a.origin}/users/ivan`, { object: uri }),
          `${a.origin}/users/ivan#main-key`,
        ),
      ).toBe(202);
      await until(async () => (await storedId(olena, uri)) === undefined);
    });

    /** What the group writes as itself: from its own actor, signed with its key. */
    const asGroup = (
      group: ReturnType<typeof remoteGroup>,
      to: Person,
      type: string,
      object: object,
    ) =>
      deliver(
        t,
        a,
        inboxOf(to),
        activity(type, group.id, { object }),
        group.keyId,
      );
    const groupNote = (
      id: string,
      group: ReturnType<typeof remoteGroup>,
      content: string,
    ) => ({ ...note(id, group, content, true), attributedTo: group.id });

    it('keeps a post for members the group writes as itself', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      await memberOf(group, olena);
      const uri = `${a.origin}/posts/${newId()}`;
      expect(
        await asGroup(group, olena, 'Create', groupNote(uri, group, 'Ours')),
      ).toBe(202);
      await until(async () => (await storedId(olena, uri)) !== undefined);
      const stored = (await feedOf(olena)).find((p) => p.url === uri)!;
      expect(stored).toMatchObject({
        visibility: 'followers',
        wall: { url: group.id },
      });
      expect(stored.content).toContain('Ours');
    });

    it('takes an edit of a post for members the group wrote as itself, keeping it', async () => {
      const group = remoteGroup();
      const olena = await registerUser(t);
      await memberOf(group, olena);
      const uri = `${a.origin}/posts/${newId()}`;
      await asGroup(group, olena, 'Create', groupNote(uri, group, 'Before'));
      await until(async () => (await storedId(olena, uri)) !== undefined);
      expect(
        await asGroup(group, olena, 'Update', {
          ...groupNote(uri, group, 'After'),
          updated: new Date(Date.now() + 1000).toISOString(),
        }),
      ).toBe(202);
      await until(async () =>
        (
          (await feedOf(olena)).find((p) => p.url === uri)?.content ?? ''
        ).includes('After'),
      );
    });
  });
});
