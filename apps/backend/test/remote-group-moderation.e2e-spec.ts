import { DataSource } from 'typeorm';
import { newId } from '../src/common/ids.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { geotaggedJpeg } from './support/images.js';
import {
  actorUri,
  deliver,
  remoteHandle,
  signedApi,
  until,
} from './support/remote-friends.js';
import { type Received, RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** Roles of people of other servers: on the group's server, then on theirs. */
describe('Moderating groups between servers (e2e)', () => {
  let t: TestApp;
  let other: RemoteServer;
  let older: RemoteServer;
  let slugs = 0;

  beforeAll(async () => {
    t = await createTestApp();
    [other, older] = await Promise.all([
      RemoteServer.start(),
      RemoteServer.start(),
    ]);
    other.speaksPletyvo({ groupMembers: 2 });
    older.speaksPletyvo();
    other.serve(
      '/users/ivan',
      other.personAt('/users/ivan', { preferredUsername: 'ivan' }),
    );
  });
  afterAll(async () => {
    await Promise.all([other.stop(), older.stop()]);
    await t.app.close();
  });

  const http = () => t.http();
  const handleOf = (person: Person) => {
    const uri = new URL(actorUri(t, person));
    return `@${person.account.username}@${uri.host}`;
  };

  describe('on the group’s server', () => {
    /** A group by request here; `role` for the member of the other server. */
    const setUp = async (role: string) => {
      const owner = await registerUser(t);
      const slug = `mods_${process.pid}_${++slugs}`;
      await http()
        .post('/api/v1/groups')
        .set(owner.auth)
        .send({ slug, name: slug, joinPolicy: 'request' })
        .expect(201);
      await http()
        .post(`/api/v1/groups/${slug}/invitations`)
        .set(owner.auth)
        .send({ handle: remoteHandle(other) })
        .expect(201);
      const api = async (method: Method, path = '', body?: object) => {
        const res = await signedApi(
          t,
          other,
          method,
          `/group-members-api/groups/${slug}${path}`,
          body,
        );
        return {
          status: res.status,
          body: res.body as Record<string, unknown> & {
            items: { actor: { handle: string }; status: string }[];
          },
        };
      };
      await api('POST', '/join');
      const give = (to: string, handle = remoteHandle(other)) =>
        http()
          .patch(`/api/v1/groups/${slug}/members/${encodeURIComponent(handle)}`)
          .set(owner.auth)
          .send({ role: to });
      if (role !== 'member') await give(role).expect(200);
      const ask = async () => {
        const person = await registerUser(t);
        await http()
          .post(`/api/v1/groups/${slug}/join`)
          .set(person.auth)
          .expect(200);
        return person;
      };
      return { owner, slug, api, give, ask };
    };
    const at = (person: Person) =>
      `/members/${encodeURIComponent(handleOf(person))}`;

    it('gives a role to a member of another server, whose server is told', async () => {
      const { slug, api } = await setUp('moderator');
      const told = await other.waitFor(
        (a) =>
          a.type === 'Update' && String(a.actor).endsWith(`/groups/${slug}`),
      );
      expect(told).toMatchObject({ object: told.actor, target: other.actorId });
      expect((told as Received & { instrument: string }).instrument).toMatch(
        /#memberships\/[0-9a-f-]{36}\/\d+$/,
      );
      expect((await api('GET')).body).toMatchObject({
        membership: { role: 'moderator' },
        permissions: { edit: false, moderate: true },
      });
    });

    it('lets a moderator of another server approve, refuse, remove, ban, invite and delete posts', async () => {
      const { owner, slug, api, ask } = await setUp('moderator');
      const [olena, taras] = [await ask(), await ask()];
      await other.waitFor(
        (a) =>
          a.type === 'Announce' &&
          String(a.actor).endsWith(`/groups/${slug}`) &&
          (a.object as Received).type === 'Join',
      );
      const pending = await api('GET', '/members?status=pending');
      expect(pending.body.items.map((m) => [m.actor.handle, m.status])).toEqual(
        [olena, taras].map((p) => [handleOf(p), 'pending']),
      );
      expect(
        (await api('PATCH', at(olena), { status: 'active' })).body,
      ).toMatchObject({ status: 'active', role: 'member' });
      expect(
        (await api('DELETE', `${at(taras)}?expect=active`)).body.errorCode,
      ).toBe('MEMBERSHIP_CHANGED');
      expect((await api('DELETE', `${at(taras)}?expect=pending`)).status).toBe(
        204,
      );
      const post = await http()
        .post(`/api/v1/walls/${slug}/posts`)
        .set(olena.auth)
        .send({ content: 'Spam', visibility: 'public' })
        .expect(201);
      const gone = await signedApi(
        t,
        other,
        'DELETE',
        `/group-members-api/posts?uri=${encodeURIComponent(post.body.url as string)}`,
      );
      expect(gone.status).toBe(204);
      expect(
        (await api('PATCH', at(olena), { status: 'banned' })).body.status,
      ).toBe('banned');
      expect((await api('DELETE', at(olena))).status).toBe(204);
      const invited = await api('POST', '/invitations', {
        handle: handleOf(olena),
      });
      expect(invited).toMatchObject({
        status: 201,
        body: { status: 'invited' },
      });
      // Not above their role.
      for (const res of [
        await api('PATCH', '', { name: 'Mine' }),
        await api('PATCH', at(owner), { status: 'banned' }),
        await api('DELETE', at(owner)),
        await api('PATCH', at(owner), { role: 'member' }),
      ])
        expect(res).toMatchObject({
          status: 403,
          body: { errorCode: 'FORBIDDEN' },
        });
    });

    it('lets an admin of another server change the settings and pictures', async () => {
      const { slug, api } = await setUp('admin');
      other.serveBytes('/avatar.jpg', await geotaggedJpeg(200, 200));
      const res = await api('PATCH', '', {
        name: 'Нова назва',
        membersHidden: true,
        avatar: { url: `${other.origin}/avatar.jpg`, alt: null },
      });
      expect(res).toMatchObject({
        status: 200,
        body: { name: 'Нова назва', membersHidden: true },
      });
      const { body } = await http().get(`/api/v1/groups/${slug}`).expect(200);
      expect(body).toMatchObject({ name: 'Нова назва', membersHidden: true });
      expect(body.appearance.avatar.url).not.toContain(other.origin);
      expect(
        await api('PATCH', '', {
          name: 'Не зміниться',
          avatar: { url: `${other.origin}/none.jpg`, alt: null },
        }),
      ).toMatchObject({
        status: 422,
        body: { errorCode: 'PICTURES_UNAVAILABLE' },
      });
      expect((await api('GET')).body.name).toBe('Нова назва');
    });

    it('lets an owner live on another server, the last one too', async () => {
      const { owner, slug, api, ask } = await setUp('owner');
      const olena = await ask();
      await http()
        .post(`/api/v1/groups/${slug}/leave`)
        .set(owner.auth)
        .expect(204);
      expect(await api('POST', '/leave')).toMatchObject({
        status: 409,
        body: { errorCode: 'LAST_OWNER' },
      });
      await api('PATCH', at(olena), { status: 'active' });
      expect((await api('PATCH', at(olena), { role: 'owner' })).body.role).toBe(
        'owner',
      );
      expect((await api('POST', '/leave')).status).toBe(204);
    });

    it('lets a plain member of another server do none of it', async () => {
      const { api, ask } = await setUp('member');
      const olena = await ask();
      for (const res of [
        await api('GET', '/members?status=pending'),
        await api('GET', '/members?status=banned'),
        await api('PATCH', at(olena), { status: 'active' }),
        await api('DELETE', at(olena)),
        await api('POST', '/invitations', { handle: handleOf(olena) }),
        await api('PATCH', '', { joinPolicy: 'open' }),
        await api('PATCH', '', {
          avatar: { url: `${other.origin}/spy.jpg`, alt: null },
        }),
      ])
        expect(res).toMatchObject({
          status: 403,
          body: { errorCode: 'FORBIDDEN' },
        });
      expect(other.gets.some((g) => g.path === '/spy.jpg')).toBe(false);
    });
  });

  describe('on the server of who moderates', () => {
    /** A group on `server` that shows `role` to people here. */
    const setUp = async (role: string, server = other) => {
      const slug = `there${++slugs}`;
      const id = `${server.origin}/groups/${slug}`;
      const handle = `@${slug}@${new URL(server.origin).host}`;
      const membership = {
        id: newId(),
        revision: 1,
        role,
        status: 'active',
        joinedAt: new Date().toISOString(),
      };
      const state = { name: 'Кіноклуб', membership };
      const card = () => ({
        slug,
        handle,
        uri: id,
        name: state.name,
        description: null,
        rules: null,
        topics: [],
        joinPolicy: 'request',
        postPolicy: 'members',
        accent: 'oak',
        coverPattern: 'weave',
        avatar: null,
        cover: null,
        counts: { members: 2, posts: 0 },
        membership: state.membership,
        permissions: {
          comment: true,
          seeMembers: true,
          edit: ['admin', 'owner'].includes(state.membership.role),
          moderate: state.membership.role !== 'member',
        },
      });
      const ivan = (fields: object = {}) => ({
        id: newId(),
        actor: {
          uri: `${other.origin}/users/ivan`,
          handle: `@ivan@${new URL(other.origin).host}`,
          name: 'Іван',
          type: 'person',
        },
        role: 'member',
        status: 'pending',
        joinedAt: null,
        ...fields,
      });
      const api = `/group-members-api/groups/${slug}`;
      server.webFinger(slug, id);
      server.serve(
        `/groups/${slug}`,
        server.personAt(`/groups/${slug}`, {
          type: 'Group',
          preferredUsername: slug,
        }),
      );
      server.serveWith(api, card);
      server.serveWith(`${api}/posts`, () => ({ items: [], nextCursor: null }));
      server.serveWith(`${api}/members`, (url) => ({
        items: [ivan({ status: url.searchParams.get('status') ?? 'active' })],
        nextCursor: null,
      }));
      server.answer('PATCH', api, (_url, body) => {
        state.name = (body as { name?: string }).name ?? state.name;
        return { status: 200, body: card() };
      });
      server.answer('POST', `${api}/invitations`, () => ({
        status: 201,
        body: ivan({ status: 'invited' }),
      }));
      const olena = await registerUser(t);
      const path = `/api/v1/groups/${encodeURIComponent(handle)}`;
      const view = async () =>
        (await http().get(path).set(olena.auth).expect(200)).body;
      const copy = async () =>
        (
          await t.app.get(DataSource).query(
            `SELECT m.id, m.role, m.origin_role FROM group_members m
             JOIN actors g ON g.id = m.group_actor_id JOIN actors p ON p.id = m.member_actor_id
             WHERE g.uri = $1 AND p.uri = $2`,
            [id, actorUri(t, olena)],
          )
        )[0] as { id: string; role: string; origin_role: string } | undefined;
      const sent = (method: string) =>
        server.sent.filter(
          (s) => s.method === method && s.path.startsWith(api),
        );
      return { slug, id, api, state, ivan, olena, path, view, copy, sent };
    };

    it('shows the role there, and never goes by it here', async () => {
      const { olena, view, copy } = await setUp('admin');
      expect(await view()).toMatchObject({
        membership: { role: 'admin' },
        permissions: { edit: true, moderate: true },
      });
      expect(await copy()).toMatchObject({
        role: 'member',
        origin_role: 'admin',
      });
      const mine = await http()
        .get('/api/v1/groups/mine')
        .set(olena.auth)
        .expect(200);
      expect(mine.body.items[0].membership.role).toBe('admin');
    });

    it('sends what a moderator does to the group’s server, as them', async () => {
      const { api, ivan, olena, path, view, sent } = await setUp('owner');
      await view();
      const key = `${actorUri(t, olena)}#main-key`;
      const list = await http()
        .get(`${path}/members?status=pending`)
        .set(olena.auth)
        .expect(200);
      expect(list.body.items).toMatchObject([
        { status: 'pending', id: expect.any(String) },
      ]);

      const changed = await http()
        .patch(path)
        .set(olena.auth)
        .send({ name: 'Інша назва' })
        .expect(200);
      expect(changed.body.name).toBe('Інша назва');
      expect(sent('PATCH').at(-1)).toMatchObject({
        body: { name: 'Інша назва' },
        signedBy: key,
      });

      // A bare name is of someone here: there, their whole address.
      const taras = await registerUser(t);
      await http()
        .post(`${path}/invitations`)
        .set(olena.auth)
        .send({ handle: taras.account.username })
        .expect(201);
      expect(sent('POST').at(-1)).toMatchObject({
        body: { handle: handleOf(taras) },
        signedBy: key,
      });

      const there = `${api}/members/${encodeURIComponent(ivan().actor.handle)}`;
      other.answer('PATCH', there, (_url, body) => ({
        status: 200,
        body: ivan({ status: 'active', ...(body as object) }),
      }));
      other.answer('DELETE', there, () => ({
        status: 409,
        body: {
          statusCode: 409,
          errorCode: 'MEMBERSHIP_CHANGED',
          message: 'No',
        },
      }));
      const here = `${path}/members/${encodeURIComponent(ivan().actor.handle)}`;
      const promoted = await http()
        .patch(here)
        .set(olena.auth)
        .send({ role: 'moderator' })
        .expect(200);
      expect(promoted.body).toMatchObject({
        role: 'moderator',
        status: 'active',
      });
      const refused = await http()
        .delete(`${here}?expect=pending`)
        .set(olena.auth)
        .expect(409);
      expect(refused.body.errorCode).toBe('MEMBERSHIP_CHANGED');
    });

    it('sends a new picture by its address here', async () => {
      const { olena, path, view, sent } = await setUp('admin');
      await view();
      const media = await http()
        .post('/api/v1/media')
        .set(olena.auth)
        .field('kind', 'avatar')
        .attach('file', await geotaggedJpeg(200, 200), 'a.jpg')
        .expect(201);
      await http()
        .patch(path)
        .set(olena.auth)
        .send({ avatarMediaId: media.body.id, coverMediaId: null })
        .expect(200);
      expect(sent('PATCH').at(-1)?.body).toEqual({
        avatar: { url: media.body.url, alt: null },
        cover: null,
      });
    });

    it('reads the role again when the group says it changed, and shows requests to join only while they moderate', async () => {
      const { id, state, olena, view, copy } = await setUp('member');
      await view();
      const inbox = `/users/${olena.account.username}/inbox`;
      const me = actorUri(t, olena);
      const say = async (fields: object) =>
        expect(
          await deliver(
            t,
            other,
            inbox,
            {
              '@context': 'https://www.w3.org/ns/activitystreams',
              actor: id,
              ...fields,
            },
            `${id}#main-key`,
          ),
        ).toBe(202);
      const roleNow = async (role: string) => {
        state.membership = {
          ...state.membership,
          role,
          revision: state.membership.revision + 1,
        };
        await say({
          id: `${id}#roles/${newId()}`,
          type: 'Update',
          object: id,
          target: me,
        });
        await until(async () => (await copy())?.origin_role === role);
      };
      const requests = async () =>
        (
          await http().get('/api/v1/notifications').set(olena.auth).expect(200)
        ).body.items.filter(
          (n: { type: string }) => n.type === 'group_join_request',
        ) as unknown[];

      await roleNow('moderator');
      expect((await copy())?.role).toBe('member');
      await say({
        id: `${id}#notices/${newId()}`,
        type: 'Announce',
        to: me,
        target: id,
        published: new Date().toISOString(),
        object: {
          id: `${id}#requests/1`,
          type: 'Join',
          actor: `${other.origin}/users/ivan`,
          object: id,
        },
      });
      await until(async () => (await requests()).length === 1);
      await roleNow('member');
      expect(await requests()).toEqual([]);
    });

    it('asks nothing of an older server', async () => {
      const { olena, path, view, sent } = await setUp('member', older);
      await view();
      await http()
        .patch(path)
        .set(olena.auth)
        .send({ name: 'Mine' })
        .expect(403);
      await http()
        .get(`${path}/members?status=banned`)
        .set(olena.auth)
        .expect(403);
      expect(sent('PATCH')).toEqual([]);
    });
  });
});
