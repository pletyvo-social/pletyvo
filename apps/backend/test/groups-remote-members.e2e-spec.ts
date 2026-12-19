import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { ActorsService } from '../src/actors/actors.service.js';
import { newId } from '../src/common/ids.js';
import { RemoteActorLookup } from '../src/federation/remote-actor-lookup.js';
import { GroupMember } from '../src/groups/group-member.entity.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { remoteHandle } from './support/remote-friends.js';
import { type Received, RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

/**
 * A group here with members on other Pletyvo servers (A's side): inviting
 * them, and telling their server what the group's moderators decide.
 */
describe('Group members from other servers (e2e)', () => {
  let t: TestApp;
  let pletyvo: RemoteServer;
  let older: RemoteServer;
  let mastodon: RemoteServer;
  let slugs = 0;

  beforeAll(async () => {
    t = await createTestApp();
    [pletyvo, older, mastodon] = await Promise.all([
      RemoteServer.start(),
      RemoteServer.start(),
      RemoteServer.start(),
    ]);
    pletyvo.speaksPletyvo();
    older.speaksPletyvo({ groupMembers: false });
  });

  afterAll(async () => {
    await Promise.all([pletyvo.stop(), older.stop(), mastodon.stop()]);
    await t.app.close();
  });

  const http = () => t.http();
  const createGroup = async (owner: Person, joinPolicy = 'invite') => {
    const slug = `remote_${process.pid}_${++slugs}`;
    const res = await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: `Group ${slug}`, joinPolicy })
      .expect(201);
    return res.body as { slug: string; url: string };
  };
  const invite = (by: Person, slug: string, handle: string) =>
    http()
      .post(`/api/v1/groups/${slug}/invitations`)
      .set(by.auth)
      .send({ handle });
  const member = (slug: string, handle: string) =>
    `/api/v1/groups/${slug}/members/${encodeURIComponent(handle)}`;
  /** What the remote server's inbox got from the group, of `type`. */
  const sent = (server: RemoteServer, group: string, type: string) =>
    server.received.filter(
      (a) => a.type === type && a.actor === group,
    ) as (Received & { object: unknown; target?: unknown })[];
  const memberships = () =>
    t.app.get<Repository<GroupMember>>(getRepositoryToken(GroupMember));
  /** Stores `remote`'s actor here, as a lookup would. */
  const known = async (server: RemoteServer) => {
    await invite(
      await registerUser(t),
      (await createGroup(await registerUser(t))).slug,
      remoteHandle(server),
    );
    const actor = await t.app.get(ActorsService).findRemote(server.actorId);
    return actor!;
  };
  /** A row for the remote person in the group, as their server's request would make it. */
  const remoteRow = async (
    server: RemoteServer,
    slug: string,
    status: 'pending' | 'active',
  ) => {
    const group = await t.app.get(ActorsService).findLocal(slug);
    const actor = await known(server);
    await memberships().insert({
      id: newId(),
      groupActorId: group!.id,
      memberActorId: actor.id,
      role: 'member',
      status,
      joinedAt: status === 'active' ? new Date() : null,
    });
  };

  describe('inviting', () => {
    it('invites someone on a Pletyvo server that takes group members, and tells their server', async () => {
      const owner = await registerUser(t);
      const { slug, url } = await createGroup(owner);
      const res = await invite(owner, slug, remoteHandle(pletyvo)).expect(201);
      expect(res.body).toMatchObject({
        status: 'invited',
        role: 'member',
        actor: { handle: remoteHandle(pletyvo) },
      });
      const got = (await pletyvo.waitFor(
        (a) => a.type === 'Invite' && a.actor === url,
      )) as Received & { object: unknown; target: unknown };
      expect(got.object).toBe(url);
      expect(got.target).toBe(pletyvo.actorId);
      // Signed by the group.
      const post = pletyvo.posts.find((p) => p.activity === got)!;
      expect(post.signedBy?.startsWith(url)).toBe(true);

      // Listed among the invitations, by their full handle.
      const list = await http()
        .get(`/api/v1/groups/${slug}/members`)
        .query({ status: 'invited' })
        .set(owner.auth)
        .expect(200);
      expect(
        (list.body as { items: { actor: { handle: string } }[] }).items.map(
          (m) => m.actor.handle,
        ),
      ).toEqual([remoteHandle(pletyvo)]);
    });

    it.each([
      ['an older Pletyvo', () => older],
      ['software that is not Pletyvo', () => mastodon],
    ])(
      'refuses someone on %s, storing and sending nothing',
      async (_name, server) => {
        const owner = await registerUser(t);
        const { slug, url } = await createGroup(owner);
        const res = await invite(owner, slug, remoteHandle(server())).expect(
          422,
        );
        expect(res.body.errorCode).toBe('REMOTE_GROUPS_UNSUPPORTED');
        const list = await http()
          .get(`/api/v1/groups/${slug}/members`)
          .query({ status: 'invited' })
          .set(owner.auth)
          .expect(200);
        expect(list.body.items).toEqual([]);
        expect(sent(server(), url, 'Invite')).toEqual([]);
      },
    );

    it('says when nobody there has the name', async () => {
      const owner = await registerUser(t);
      const { slug } = await createGroup(owner);
      const host = new URL(pletyvo.origin).host;
      vi.spyOn(t.app.get(RemoteActorLookup), 'lookup').mockResolvedValueOnce({
        status: 'not_found',
      });
      const res = await invite(owner, slug, `@nobody@${host}`).expect(404);
      expect(res.body.errorCode).toBe('PROFILE_NOT_FOUND');
    });

    it('says when their server is silent and nobody of that name is known', async () => {
      const owner = await registerUser(t);
      const { slug } = await createGroup(owner);
      const host = new URL(pletyvo.origin).host;
      vi.spyOn(t.app.get(RemoteActorLookup), 'lookup').mockResolvedValueOnce({
        status: 'unreachable',
      });
      const res = await invite(owner, slug, `@ghost@${host}`).expect(502);
      expect(res.body.errorCode).toBe('SERVER_UNREACHABLE');
    });

    it('refuses a handle that is no address', async () => {
      const owner = await registerUser(t);
      const { slug } = await createGroup(owner);
      const res = await invite(owner, slug, '@a@b@c').expect(404);
      expect(res.body.errorCode).toBe('PROFILE_NOT_FOUND');
    });

    it('invites once: asking again is a 409 and sends nothing more', async () => {
      const owner = await registerUser(t);
      const { slug, url } = await createGroup(owner);
      await invite(owner, slug, remoteHandle(pletyvo)).expect(201);
      await pletyvo.waitFor((a) => a.type === 'Invite' && a.actor === url);
      const again = await invite(owner, slug, remoteHandle(pletyvo)).expect(
        409,
      );
      expect(again.body.errorCode).toBe('MEMBERSHIP_EXISTS');
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(sent(pletyvo, url, 'Invite')).toHaveLength(1);
    });

    it('lets only moderators invite', async () => {
      const owner = await registerUser(t);
      const someone = await registerUser(t);
      const { slug } = await createGroup(owner, 'open');
      await http()
        .post(`/api/v1/groups/${slug}/join`)
        .set(someone.auth)
        .expect(200);
      await invite(someone, slug, remoteHandle(pletyvo)).expect(403);
    });
  });

  describe('what the moderators decide, told to their server', () => {
    it('takes back an invitation with a Reject of it', async () => {
      const owner = await registerUser(t);
      const { slug, url } = await createGroup(owner);
      await invite(owner, slug, remoteHandle(pletyvo)).expect(201);
      const invited = await pletyvo.waitFor(
        (a) => a.type === 'Invite' && a.actor === url,
      );
      await http()
        .delete(member(slug, remoteHandle(pletyvo)))
        .query({ expect: 'invited' })
        .set(owner.auth)
        .expect(204);
      const reject = (await pletyvo.waitFor(
        (a) => a.type === 'Reject' && a.actor === url,
      )) as Received & { object: { type: string; id: string } };
      expect(reject.object).toMatchObject({ type: 'Invite', id: invited.id });
    });

    it('approves a request with an Accept of their Join', async () => {
      const owner = await registerUser(t);
      const { slug, url } = await createGroup(owner, 'request');
      await remoteRow(pletyvo, slug, 'pending');
      await http()
        .patch(member(slug, remoteHandle(pletyvo)))
        .set(owner.auth)
        .send({ status: 'active' })
        .expect(200);
      const accept = (await pletyvo.waitFor(
        (a) => a.type === 'Accept' && a.actor === url,
      )) as Received & {
        object: { type: string; actor: string; object: string };
      };
      expect(accept.object).toMatchObject({
        type: 'Join',
        actor: pletyvo.actorId,
        object: url,
      });
    });

    it('refuses a request with a Reject of their Join', async () => {
      const owner = await registerUser(t);
      const { slug, url } = await createGroup(owner, 'request');
      await remoteRow(pletyvo, slug, 'pending');
      await http()
        .delete(member(slug, remoteHandle(pletyvo)))
        .query({ expect: 'pending' })
        .set(owner.auth)
        .expect(204);
      const reject = (await pletyvo.waitFor(
        (a) => a.type === 'Reject' && a.actor === url,
      )) as Received & { object: { type: string } };
      expect(reject.object).toMatchObject({ type: 'Join' });
    });

    it.each([
      [
        'kicks',
        (slug: string, owner: Person) =>
          http()
            .delete(member(slug, remoteHandle(pletyvo)))
            .query({ expect: 'active' })
            .set(owner.auth)
            .expect(204),
      ],
      [
        'bans',
        (slug: string, owner: Person) =>
          http()
            .patch(member(slug, remoteHandle(pletyvo)))
            .set(owner.auth)
            .send({ status: 'banned' })
            .expect(200),
      ],
    ])('%s a member with a Remove', async (_name, act) => {
      const owner = await registerUser(t);
      const { slug, url } = await createGroup(owner, 'open');
      await remoteRow(pletyvo, slug, 'active');
      await act(slug, owner);
      const remove = (await pletyvo.waitFor(
        (a) => a.type === 'Remove' && a.actor === url,
      )) as Received & { object: string; target: string };
      expect(remove.object).toBe(pletyvo.actorId);
      expect(remove.target).toBe(url);
    });

    it('tells other servers nothing about people here', async () => {
      const owner = await registerUser(t);
      const local = await registerUser(t);
      const { slug, url } = await createGroup(owner);
      await invite(owner, slug, local.account.username).expect(201);
      await http()
        .delete(member(slug, local.account.username))
        .query({ expect: 'invited' })
        .set(owner.auth)
        .expect(204);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(
        [pletyvo, older, mastodon].flatMap((s) =>
          s.received.filter((a) => a.actor === url),
        ),
      ).toEqual([]);
    });
  });
});
