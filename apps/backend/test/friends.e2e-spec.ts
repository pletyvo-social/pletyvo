import { DataSource } from 'typeorm';
import { ActivityLog } from '../src/common/activity-log.js';
import { newId } from '../src/common/ids.js';
import { FederatedActors } from '../src/federation/federated-actors.service.js';
import { FederationService } from '../src/federation/federation.service.js';
import { InboxHandlers } from '../src/federation/inbox.handlers.js';
import { RemoteActorLookup } from '../src/federation/remote-actor-lookup.js';
import { InstanceUrls } from '../src/instance/instance-urls.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  actorUri,
  befriendRemote,
  deliver,
  remoteActivity,
  remoteHandle,
  until,
} from './support/remote-friends.js';
import { type Received, RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

describe('Friends (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();
  const name = (person: Person) => person.account.username;

  const ask = (from: Person, address: string) =>
    http().post('/api/v1/friends/requests').set(from.auth).send({ address });
  const accept = (by: Person, from: Person) =>
    http()
      .post(`/api/v1/friends/requests/${name(from)}/accept`)
      .set(by.auth);
  const dropRequest = (by: Person, other: Person) =>
    http()
      .delete(`/api/v1/friends/requests/${name(other)}`)
      .set(by.auth);
  const unfriend = (by: Person, other: Person) =>
    http()
      .delete(`/api/v1/friends/${name(other)}`)
      .set(by.auth);
  const friends = (of: Person) =>
    http().get('/api/v1/friends').set(of.auth).expect(200);
  const requests = (of: Person, direction: 'incoming' | 'outgoing') =>
    http()
      .get('/api/v1/friends/requests')
      .query({ direction })
      .set(of.auth)
      .expect(200);
  const names = (res: { body: { items: { actor: { username: string } }[] } }) =>
    res.body.items.map((item) => item.actor.username);
  const friendshipSeenBy = async (viewer: Person, other: Person) =>
    (
      await http()
        .get(`/api/v1/profiles/${name(other)}`)
        .set(viewer.auth)
        .expect(200)
    ).body.friendship as string | undefined;

  it('asks, accepts and lists friends on both sides', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);

    const asked = await ask(
      olena,
      t.app.get(InstanceUrls).handle(name(ivan)),
    ).expect(200);
    expect(asked.body).toMatchObject({
      actor: { username: name(ivan) },
      friendship: 'requested',
      since: expect.any(String),
    });
    // Asking again changes nothing.
    await ask(olena, name(ivan)).expect(200);

    expect(names(await requests(olena, 'outgoing'))).toEqual([name(ivan)]);
    expect(names(await requests(ivan, 'incoming'))).toEqual([name(olena)]);
    expect((await requests(ivan, 'incoming')).body.items[0].friendship).toBe(
      'incoming',
    );
    expect(await friendshipSeenBy(olena, ivan)).toBe('requested');
    expect(await friendshipSeenBy(ivan, olena)).toBe('incoming');

    const accepted = await accept(ivan, olena).expect(200);
    expect(accepted.body).toMatchObject({
      actor: { username: name(olena) },
      friendship: 'friends',
    });
    // Accepting again changes nothing.
    await accept(ivan, olena).expect(200);

    expect(names(await friends(olena))).toEqual([name(ivan)]);
    expect(names(await friends(ivan))).toEqual([name(olena)]);
    expect((await requests(ivan, 'incoming')).body.items).toEqual([]);
    expect((await requests(olena, 'outgoing')).body.items).toEqual([]);
    expect(await friendshipSeenBy(olena, ivan)).toBe('friends');
    expect(await friendshipSeenBy(ivan, olena)).toBe('friends');
    // A friend asking again is still a friend.
    expect((await ask(ivan, name(olena)).expect(200)).body.friendship).toBe(
      'friends',
    );
  });

  it('makes two people who ask each other friends', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    await ask(olena, name(ivan)).expect(200);
    const crossed = await ask(ivan, name(olena)).expect(200);
    expect(crossed.body.friendship).toBe('friends');
    expect(names(await friends(olena))).toEqual([name(ivan)]);
  });

  it('takes back, turns down and ends friendships', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const record = vi.spyOn(t.app.get(ActivityLog), 'record');

    await ask(olena, name(ivan)).expect(200);
    await dropRequest(olena, ivan).expect(204);
    expect((await requests(ivan, 'incoming')).body.items).toEqual([]);
    expect(await friendshipSeenBy(ivan, olena)).toBe('none');

    await ask(olena, name(ivan)).expect(200);
    await dropRequest(ivan, olena).expect(204);
    expect((await requests(olena, 'outgoing')).body.items).toEqual([]);
    await dropRequest(ivan, olena)
      .expect(404)
      .expect((res) =>
        expect(res.body.errorCode).toBe('FRIEND_REQUEST_NOT_FOUND'),
      );
    await accept(ivan, olena)
      .expect(404)
      .expect((res) =>
        expect(res.body.errorCode).toBe('FRIEND_REQUEST_NOT_FOUND'),
      );

    await ask(olena, name(ivan)).expect(200);
    await accept(ivan, olena).expect(200);
    await unfriend(olena, ivan).expect(204);
    expect((await friends(olena)).body.items).toEqual([]);
    expect((await friends(ivan)).body.items).toEqual([]);
    await unfriend(olena, ivan)
      .expect(404)
      .expect((res) => expect(res.body.errorCode).toBe('NOT_FRIENDS'));

    const events = record.mock.calls.map(([event]) => event);
    expect(events).toEqual([
      'friend.requested',
      'friend.request_withdrawn',
      'friend.requested',
      'friend.request_declined',
      'friend.requested',
      'friend.accepted',
      'friend.removed',
    ]);
    record.mockRestore();
  });

  it('refuses oneself and unknown people', async () => {
    const olena = await registerUser(t);
    await ask(olena, name(olena))
      .expect(422)
      .expect((res) => expect(res.body.errorCode).toBe('FRIEND_SELF'));
    await ask(olena, 'nobody_here_at_all')
      .expect(404)
      .expect((res) => expect(res.body.errorCode).toBe('PROFILE_NOT_FOUND'));
    await ask(olena, 'not a handle')
      .expect(404)
      .expect((res) => expect(res.body.errorCode).toBe('PROFILE_NOT_FOUND'));
  });

  it('needs a signed-in user, and leaves friendship out of profiles for others', async () => {
    const olena = await registerUser(t);
    await http().get('/api/v1/friends').expect(401);
    const own = await http()
      .get(`/api/v1/profiles/${name(olena)}`)
      .set(olena.auth)
      .expect(200);
    expect(own.body).not.toHaveProperty('friendship');
    const anonymous = await http()
      .get(`/api/v1/profiles/${name(olena)}`)
      .expect(200);
    expect(anonymous.body).not.toHaveProperty('friendship');
  });

  it('lists friends by when the friendship began, the latest first', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const petro = await registerUser(t);
    // Olena asks Ivan first, Petro second; Petro answers first.
    await ask(olena, name(ivan)).expect(200);
    await ask(olena, name(petro)).expect(200);
    await accept(petro, olena).expect(200);
    await accept(ivan, olena).expect(200);
    expect(names(await friends(olena))).toEqual([name(ivan), name(petro)]);
  });

  it('turns down or takes back only the request the user saw', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    await ask(olena, name(ivan)).expect(200);
    // Ivan has no outgoing request to Olena: his incoming one stays.
    await http()
      .delete(`/api/v1/friends/requests/${name(olena)}`)
      .query({ direction: 'outgoing' })
      .set(ivan.auth)
      .expect(404)
      .expect((res) =>
        expect(res.body.errorCode).toBe('FRIEND_REQUEST_NOT_FOUND'),
      );
    expect(names(await requests(ivan, 'incoming'))).toEqual([name(olena)]);
    await http()
      .delete(`/api/v1/friends/requests/${name(olena)}`)
      .query({ direction: 'incoming' })
      .set(ivan.auth)
      .expect(204);
    expect(names(await requests(ivan, 'incoming'))).toEqual([]);
  });

  const summary = async (of: Person) =>
    (await http().get('/api/v1/friends/summary').set(of.auth).expect(200))
      .body as {
      friends: number;
      incoming: number;
      outgoing: number;
      servers: { domain: string; local: boolean; friends: number }[];
    };
  const lookup = (by: Person, address: string) =>
    http().get('/api/v1/friends/lookup').query({ address }).set(by.auth);
  const befriend = async (a: Person, b: Person) => {
    await ask(a, name(b)).expect(200);
    await accept(b, a).expect(200);
  };

  it('counts friends and requests, and the servers of friends', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const petro = await registerUser(t);
    const marta = await registerUser(t);
    await befriend(olena, ivan);
    await ask(olena, name(petro)).expect(200);
    await ask(marta, name(olena)).expect(200);

    expect(await summary(olena)).toEqual({
      friends: 1,
      incoming: 1,
      outgoing: 1,
      servers: [
        { domain: t.app.get(InstanceUrls).domain, local: true, friends: 1 },
      ],
    });
    expect(await summary(petro)).toEqual({
      friends: 0,
      incoming: 1,
      outgoing: 0,
      servers: [],
    });
    await http().get('/api/v1/friends/summary').expect(401);
  });

  it('finds friends by name and by server', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const petro = await registerUser(t);
    await befriend(olena, ivan);
    await befriend(olena, petro);
    const find = async (query: Record<string, string>) =>
      names(
        await http()
          .get('/api/v1/friends')
          .query(query)
          .set(olena.auth)
          .expect(200),
      );

    expect(await find({ query: name(ivan).slice(2).toUpperCase() })).toEqual([
      name(ivan),
    ]);
    // `%` and `_` match only themselves.
    expect(await find({ query: '%' })).toEqual([]);
    expect(await find({ query: '  ' })).toEqual([name(petro), name(ivan)]);
    expect(await find({ server: t.app.get(InstanceUrls).domain })).toEqual([
      name(petro),
      name(ivan),
    ]);
    expect(await find({ server: 'elsewhere.example' })).toEqual([]);
  });

  it('counts the friends two people have in common', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const petro = await registerUser(t);
    const marta = await registerUser(t);
    await befriend(olena, ivan);
    await befriend(petro, ivan);
    await befriend(olena, marta);
    await befriend(petro, marta);

    const asked = await ask(petro, name(olena)).expect(200);
    expect(asked.body.mutualFriends).toBe(2);
    const incoming = await requests(olena, 'incoming');
    expect(incoming.body.items[0]).toMatchObject({
      actor: { username: name(petro) },
      mutualFriends: 2,
    });
    // Ivan and Marta aren't friends, so they have Olena and Petro in common.
    const list = await friends(ivan);
    expect(
      list.body.items.map(
        (item: { mutualFriends: number }) => item.mutualFriends,
      ),
    ).toEqual([0, 0]);
    expect((await lookup(ivan, name(marta)).expect(200)).body).toMatchObject({
      friendship: 'none',
      mutualFriends: 2,
    });
  });

  it('sends a few words with a request, until it is answered', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);

    await http()
      .post('/api/v1/friends/requests')
      .set(olena.auth)
      .send({ address: name(ivan), message: 'x'.repeat(301) })
      .expect(400);
    const asked = await http()
      .post('/api/v1/friends/requests')
      .set(olena.auth)
      .send({ address: name(ivan), message: '  Привіт! Бачилися на толоці.  ' })
      .expect(200);
    expect(asked.body.message).toBe('Привіт! Бачилися на толоці.');
    expect((await requests(ivan, 'incoming')).body.items[0].message).toBe(
      'Привіт! Бачилися на толоці.',
    );
    expect((await requests(olena, 'outgoing')).body.items[0].message).toBe(
      'Привіт! Бачилися на толоці.',
    );
    expect((await lookup(ivan, name(olena)).expect(200)).body).toMatchObject({
      friendship: 'incoming',
      message: 'Привіт! Бачилися на толоці.',
    });

    const accepted = await accept(ivan, olena).expect(200);
    expect(accepted.body.message).toBeNull();
    expect((await friends(ivan)).body.items[0].message).toBeNull();
  });

  it('strips control and bidi characters from the message', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const petro = await registerUser(t);

    // A NUL would fail the insert; a bidi override could disguise the text.
    const asked = await http()
      .post('/api/v1/friends/requests')
      .set(olena.auth)
      .send({ address: name(ivan), message: 'При\u0000віт \u202Eтут' })
      .expect(200);
    expect(asked.body.message).toBe('Привіт тут');
    expect((await requests(ivan, 'incoming')).body.items[0].message).toBe(
      'Привіт тут',
    );

    // Nothing left after normalizing: sent as no message.
    const blank = await http()
      .post('/api/v1/friends/requests')
      .set(olena.auth)
      .send({ address: name(petro), message: ' \u0000\u202E\u200B\t\r\n ' })
      .expect(200);
    expect(blank.body.message).toBeNull();
    expect(
      (await requests(petro, 'incoming')).body.items[0].message,
    ).toBeNull();
  });

  it('looks people up before asking them', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);

    const found = await lookup(
      olena,
      t.app.get(InstanceUrls).handle(name(ivan)),
    ).expect(200);
    expect(found.body).toMatchObject({
      actor: { username: name(ivan) },
      friendship: 'none',
      since: null,
      mutualFriends: 0,
      message: null,
      summary: null,
    });
    await ask(olena, name(ivan)).expect(200);
    expect((await lookup(olena, name(ivan)).expect(200)).body).toMatchObject({
      friendship: 'requested',
      since: expect.any(String),
    });

    await lookup(olena, name(olena))
      .expect(422)
      .expect((res) => expect(res.body.errorCode).toBe('FRIEND_SELF'));
    await lookup(olena, 'nobody_here_at_all')
      .expect(404)
      .expect((res) => expect(res.body.errorCode).toBe('PROFILE_NOT_FOUND'));
    await http()
      .get('/api/v1/friends/lookup')
      .query({ address: name(ivan) })
      .expect(401);
  });

  describe('with people on other servers', () => {
    let remote: RemoteServer;

    beforeAll(async () => {
      remote = await RemoteServer.start();
    });

    afterAll(async () => {
      await remote.stop();
    });

    afterEach(() => vi.restoreAllMocks());

    const handle = () => remoteHandle(remote);
    const path = () => encodeURIComponent(handle());
    const inbox = (person: Person) => `/users/${name(person)}/inbox`;
    const errorCode =
      (code: string) => (res: { body: { errorCode: string } }) =>
        expect(res.body.errorCode).toBe(code);
    /** What `person` sent the remote server, in the order it arrived. */
    const sentBy = (person: Person) =>
      remote.received.filter((a) => a.actor === actorUri(t, person));
    /** Waits for what `person` sent of `type`, one `also` accepts if given. */
    const sent = (
      person: Person,
      type: string,
      also?: (activity: Received) => boolean,
    ) =>
      remote.waitFor(
        (a) =>
          a.type === type &&
          a.actor === actorUri(t, person) &&
          (also?.(a) ?? true),
      );
    /** The follows between `person` and the remote server's actor. */
    const followsWith = async (person: Person) =>
      (await t.app.get(DataSource).query(
        `SELECT CASE WHEN f.follower_actor_id = l.id THEN 'mine' ELSE 'theirs' END AS side,
                f.status, f.uri
           FROM follows f
           JOIN actors l ON l.uri = $1
           JOIN actors r ON r.uri = $2
          WHERE (f.follower_actor_id = l.id AND f.followed_actor_id = r.id)
             OR (f.follower_actor_id = r.id AND f.followed_actor_id = l.id)
          ORDER BY side`,
        [actorUri(t, person), remote.actorId],
      )) as { side: string; status: string; uri: string }[];
    /** The remote asks `person` to be friends: its Follow. */
    const asked = async (person: Person) => {
      const follow = remoteActivity(remote, 'Follow', actorUri(t, person));
      expect(await deliver(t, remote, inbox(person), follow)).toBe(202);
      await until(
        async () => (await requests(person, 'incoming')).body.items.length > 0,
      );
      return follow;
    };
    const hideProfile = (person: Person) =>
      http()
        .patch('/api/v1/profiles/me/settings')
        .set(person.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);
    const acceptRemote = (person: Person) =>
      http()
        .post(`/api/v1/friends/requests/${path()}/accept`)
        .set(person.auth)
        .expect(200);
    /**
     * Something held until `release()`: `reached` resolves once it waits,
     * `hold()` waits there.
     */
    const gate = () => {
      let release!: () => void;
      let reach!: () => void;
      const open = new Promise<void>((resolve) => (release = resolve));
      const reached = new Promise<void>((resolve) => (reach = resolve));
      const hold = () => {
        reach();
        return open;
      };
      return { reached, release, hold };
    };
    /**
     * Holds the first sending of `person`'s friendship changes before it
     * reads their follows: FriendFederation looks the person up first.
     */
    const holdChange = async (person: Person) => {
      const [{ id }] = (await t.app
        .get(DataSource)
        .query('SELECT id FROM actors WHERE uri = $1', [
          actorUri(t, person),
        ])) as { id: string }[];
      const federated = t.app.get(FederatedActors);
      const findById = federated.findById.bind(federated);
      const held = gate();
      let first = true;
      vi.spyOn(federated, 'findById').mockImplementation(
        async (actorId, options) => {
          if (actorId === id && first) {
            first = false;
            await held.hold();
          }
          return findById(actorId, options);
        },
      );
      return held;
    };
    /**
     * Holds the first activity a friendship change hands to Fedify, made
     * and on its way.
     */
    const holdFirstSend = () => {
      const federation = t.app.get(FederationService);
      const context = federation.context.bind(federation);
      const held = gate();
      let first = true;
      vi.spyOn(federation, 'context').mockImplementation(() => {
        const ctx = context();
        const send = ctx.sendActivity.bind(ctx) as (
          ...args: unknown[]
        ) => Promise<void>;
        ctx.sendActivity = (async (...args: unknown[]) => {
          if (first) {
            first = false;
            await held.hold();
          }
          return send(...args);
        }) as typeof ctx.sendActivity;
        return ctx;
      });
      return held;
    };

    it('looks someone up on another server', async () => {
      const olena = await registerUser(t);
      const found = await lookup(olena, handle()).expect(200);
      expect(found.body).toMatchObject({
        actor: { handle: handle(), displayName: 'Remote Person' },
        friendship: 'none',
        since: null,
        mutualFriends: 0,
        message: null,
      });
    });

    it('says when nobody has the name there, or their server is silent', async () => {
      const olena = await registerUser(t);
      const lookups = vi.spyOn(t.app.get(RemoteActorLookup), 'lookup');
      lookups.mockResolvedValueOnce({ status: 'not_found' });
      await lookup(olena, '@ghost@remote.example')
        .expect(404)
        .expect(errorCode('ACTOR_NOT_FOUND'));
      lookups.mockResolvedValueOnce({ status: 'unreachable' });
      await ask(olena, '@ghost@silent.example')
        .expect(502)
        .expect(errorCode('SERVER_UNREACHABLE'));
      // A group is nobody to be friends with.
      lookups.mockResolvedValueOnce({
        status: 'found',
        actor: {
          type: 'group',
          uri: 'https://remote.example/groups/club',
          username: 'club',
          domain: 'remote.example',
          inboxUrl: 'https://remote.example/groups/club/inbox',
          sharedInboxUrl: null,
          displayName: 'Club',
          summary: null,
          iconUrl: null,
          imageUrl: null,
          publicKeyPem: null,
        },
      });
      await lookup(olena, '@club@remote.example')
        .expect(404)
        .expect(errorCode('PROFILE_NOT_FOUND'));
      // Answering and ending never ask the other server: nobody known
      // here is nobody to answer.
      const ghost = encodeURIComponent('@ghost@remote.example');
      await http()
        .post(`/api/v1/friends/requests/${ghost}/accept`)
        .set(olena.auth)
        .expect(404)
        .expect(errorCode('PROFILE_NOT_FOUND'));
      await http()
        .delete(`/api/v1/friends/requests/${ghost}`)
        .set(olena.auth)
        .expect(404)
        .expect(errorCode('PROFILE_NOT_FOUND'));
      await http()
        .delete(`/api/v1/friends/${ghost}`)
        .set(olena.auth)
        .expect(404)
        .expect(errorCode('PROFILE_NOT_FOUND'));
      expect(lookups).toHaveBeenCalledTimes(3);
    });

    it('asks someone on another server, who accepts and follows back', async () => {
      const olena = await registerUser(t);
      const actor = actorUri(t, olena);
      const res = await http()
        .post('/api/v1/friends/requests')
        .set(olena.auth)
        .send({ address: handle(), message: 'Привіт!\n\nЦе Олена.' })
        .expect(200);
      expect(res.body).toMatchObject({
        actor: { handle: handle() },
        friendship: 'requested',
        message: 'Привіт!\n\nЦе Олена.',
      });
      const follow = await sent(olena, 'Follow');
      expect(follow.id).toMatch(`${actor}#follows/`);
      expect(follow).toMatchObject({
        object: remote.actorId,
        content: '<p>Привіт!</p><p>Це Олена.</p>',
      });
      expect(await followsWith(olena)).toEqual([
        { side: 'mine', status: 'pending', uri: follow.id },
      ]);

      expect(
        await deliver(
          t,
          remote,
          inbox(olena),
          remoteActivity(remote, 'Accept', follow.id),
        ),
      ).toBe(202);
      const back = remoteActivity(remote, 'Follow', actor);
      expect(await deliver(t, remote, inbox(olena), back)).toBe(202);
      await until(async () => (await friends(olena)).body.items.length === 1);
      expect((await friends(olena)).body.items).toMatchObject([
        { actor: { handle: handle() }, friendship: 'friends' },
      ]);
      expect(await followsWith(olena)).toEqual([
        { side: 'mine', status: 'accepted', uri: follow.id },
        { side: 'theirs', status: 'accepted', uri: back.id },
      ]);
    });

    it('accepts a request from another server, and tells that server', async () => {
      const olena = await registerUser(t);
      const actor = actorUri(t, olena);
      const theirs = await asked(olena);

      const res = await http()
        .post(`/api/v1/friends/requests/${path()}/accept`)
        .set(olena.auth)
        .expect(200);
      expect(res.body).toMatchObject({
        actor: { handle: handle() },
        friendship: 'friends',
      });
      const accept = await sent(olena, 'Accept');
      expect(accept.id).toMatch(`${actor}#accepts/`);
      expect(accept.object).toMatchObject({
        type: 'Follow',
        id: theirs.id,
        actor: remote.actorId,
        object: actor,
      });
      const follow = await sent(olena, 'Follow');
      expect(follow.id).toMatch(`${actor}#follows/`);
      expect(follow.object).toBe(remote.actorId);
      expect(follow).not.toHaveProperty('content');
      expect(sentBy(olena)).toEqual([accept, follow]);
      expect(await followsWith(olena)).toEqual([
        { side: 'mine', status: 'accepted', uri: follow.id },
        { side: 'theirs', status: 'accepted', uri: theirs.id },
      ]);
    });

    it('befriends someone on another server who asked first, when asked back', async () => {
      const olena = await registerUser(t);
      const theirs = await asked(olena);

      const res = await ask(olena, handle()).expect(200);
      expect(res.body.friendship).toBe('friends');
      const accept = await sent(olena, 'Accept');
      expect(accept.object).toMatchObject({ id: theirs.id });
      const follow = await sent(olena, 'Follow');
      expect(sentBy(olena)).toEqual([accept, follow]);
      expect(await followsWith(olena)).toEqual([
        { side: 'mine', status: 'accepted', uri: follow.id },
        { side: 'theirs', status: 'accepted', uri: theirs.id },
      ]);
    });

    it('accepts a request from a server that already accepted the user’s follow', async () => {
      const olena = await registerUser(t);
      const actor = actorUri(t, olena);
      const theirs = await asked(olena);
      // The user's follow, accepted there before their request came.
      const mine = `${actor}#follows/${newId()}`;
      await t.app.get(DataSource).query(
        `INSERT INTO follows (id, follower_actor_id, followed_actor_id, status, uri)
         SELECT $1, l.id, r.id, 'accepted', $2
           FROM actors l, actors r WHERE l.uri = $3 AND r.uri = $4`,
        [newId(), mine, actor, remote.actorId],
      );

      await http()
        .post(`/api/v1/friends/requests/${path()}/accept`)
        .set(olena.auth)
        .expect(200)
        .expect((res) => expect(res.body.friendship).toBe('friends'));
      const accept = await sent(olena, 'Accept');
      expect(accept.object).toMatchObject({ id: theirs.id });
      const follow = await sent(olena, 'Follow');
      expect(follow.id).toBe(mine);
      expect(await followsWith(olena)).toEqual([
        { side: 'mine', status: 'accepted', uri: mine },
        { side: 'theirs', status: 'accepted', uri: theirs.id },
      ]);
    });

    it('turns down a request from another server, and tells that server', async () => {
      const olena = await registerUser(t);
      const actor = actorUri(t, olena);
      const theirs = await asked(olena);

      await http()
        .delete(`/api/v1/friends/requests/${path()}`)
        .query({ direction: 'incoming' })
        .set(olena.auth)
        .expect(204);
      const reject = await sent(olena, 'Reject');
      expect(reject.id).toMatch(`${actor}#rejects/`);
      expect(reject.object).toMatchObject({
        type: 'Follow',
        id: theirs.id,
        actor: remote.actorId,
        object: actor,
      });
      expect(await followsWith(olena)).toEqual([]);
    });

    it('takes back a request to another server, and tells that server', async () => {
      const olena = await registerUser(t);
      const actor = actorUri(t, olena);
      await ask(olena, handle()).expect(200);
      const follow = await sent(olena, 'Follow');
      await http()
        .delete(`/api/v1/friends/requests/${path()}`)
        .query({ direction: 'outgoing' })
        .set(olena.auth)
        .expect(204);

      const undo = await sent(olena, 'Undo');
      expect(undo.id).toMatch(`${actor}#undos/`);
      expect(undo.object).toMatchObject({
        type: 'Follow',
        id: follow.id,
        actor,
        object: remote.actorId,
      });
      expect(sentBy(olena)).toEqual([follow, undo]);
      expect(await followsWith(olena)).toEqual([]);
    });

    it('ends a friendship with someone on another server, and tells that server', async () => {
      const olena = await registerUser(t);
      const actor = actorUri(t, olena);
      const { follow, back } = await befriendRemote(t, olena, remote);
      // The handshake is over once our Accept of their Follow back is there.
      await sent(
        olena,
        'Accept',
        (a) => (a.object as { id?: string })?.id === back,
      );

      await http()
        .delete(`/api/v1/friends/${path()}`)
        .set(olena.auth)
        .expect(204);
      const reject = await sent(olena, 'Reject');
      const undo = await sent(olena, 'Undo');
      expect(undo.object).toMatchObject({
        type: 'Follow',
        id: follow,
        actor,
        object: remote.actorId,
      });
      expect(reject.object).toMatchObject({
        type: 'Follow',
        id: back,
        actor: remote.actorId,
        object: actor,
      });
      // Their server's own answers aren't sent back to it.
      expect(sentBy(olena).map((a) => a.type)).toEqual([
        'Follow',
        'Accept',
        'Undo',
        'Reject',
      ]);
      expect((await friends(olena)).body.items).toEqual([]);
      expect(await followsWith(olena)).toEqual([]);
    });

    it('sends nothing back for what another server changed', async () => {
      const olena = await registerUser(t);
      const theirs = await asked(olena);
      expect(
        await deliver(
          t,
          remote,
          inbox(olena),
          remoteActivity(remote, 'Undo', theirs),
        ),
      ).toBe(202);
      await until(
        async () => (await requests(olena, 'incoming')).body.items.length === 0,
      );
      await ask(olena, handle()).expect(200);
      const first = await sent(olena, 'Follow');
      expect(
        await deliver(
          t,
          remote,
          inbox(olena),
          remoteActivity(remote, 'Reject', first.id),
        ),
      ).toBe(202);
      await until(
        async () => (await requests(olena, 'outgoing')).body.items.length === 0,
      );

      // Asked again: what was sent until then arrived before this.
      await ask(olena, handle()).expect(200);
      const second = await sent(olena, 'Follow', (a) => a.id !== first.id);
      expect(sentBy(olena)).toEqual([first, second]);
    });

    it('sends the user’s Follow when theirs crossed it, then the Accept of theirs', async () => {
      const olena = await registerUser(t);
      const held = await holdChange(olena);
      await ask(olena, handle()).expect(200);
      await held.reached;
      // Their Follow comes before the user's is sent: they asked too.
      const theirs = remoteActivity(remote, 'Follow', actorUri(t, olena));
      expect(await deliver(t, remote, inbox(olena), theirs)).toBe(202);
      await until(async () => (await friends(olena)).body.items.length === 1);
      held.release();

      const follow = await sent(olena, 'Follow');
      const accept = await sent(olena, 'Accept');
      expect(accept.object).toMatchObject({ type: 'Follow', id: theirs.id });
      expect(sentBy(olena)).toEqual([follow, accept]);
      expect(await followsWith(olena)).toEqual([
        { side: 'mine', status: 'accepted', uri: follow.id },
        { side: 'theirs', status: 'accepted', uri: theirs.id },
      ]);
    });

    it('sends what an accept made only for the friendship it made', async () => {
      const olena = await registerUser(t);
      const first = await asked(olena);
      const held = await holdChange(olena);
      await acceptRemote(olena);
      await held.reached;
      const [mine] = await followsWith(olena);
      // Ended, asked and accepted again before the first accept is sent.
      await http()
        .delete(`/api/v1/friends/${path()}`)
        .set(olena.auth)
        .expect(204);
      const second = await asked(olena);
      await acceptRemote(olena);
      held.release();

      // The second friendship's Follow is the last thing sent.
      await sent(olena, 'Follow');
      const all = sentBy(olena);
      expect(all.map((a) => a.type)).toEqual([
        'Undo',
        'Reject',
        'Accept',
        'Follow',
      ]);
      const [undo, reject, accept, follow] = all;
      expect(undo.object).toMatchObject({ type: 'Follow', id: mine.uri });
      expect(reject.object).toMatchObject({ type: 'Follow', id: first.id });
      expect(accept.object).toMatchObject({ type: 'Follow', id: second.id });
      expect(await followsWith(olena)).toEqual([
        { side: 'mine', status: 'accepted', uri: follow.id },
        { side: 'theirs', status: 'accepted', uri: second.id },
      ]);
    });

    it('queues the Undo of a friendship ended there after what accepting it sends', async () => {
      const olena = await registerUser(t);
      const theirs = await asked(olena);
      const held = holdFirstSend();
      await acceptRemote(olena);
      // The Accept and the Follow are made, on their way out, when their
      // Undo ends the friendship.
      await held.reached;
      expect(
        await deliver(
          t,
          remote,
          inbox(olena),
          remoteActivity(remote, 'Undo', theirs),
        ),
      ).toBe(202);
      await until(async () => (await followsWith(olena)).length === 0);
      held.release();

      const accept = await sent(olena, 'Accept');
      const follow = await sent(olena, 'Follow');
      const undo = await sent(olena, 'Undo');
      // Their server takes the Follow as a request, which the Undo ends.
      expect(sentBy(olena)).toEqual([accept, follow, undo]);
      expect(accept.object).toMatchObject({ id: theirs.id });
      expect(undo.object).toMatchObject({ type: 'Follow', id: follow.id });
      expect((await friends(olena)).body.items).toEqual([]);
    });

    it('asks someone on another server while the user’s profile is for signed-in people only, and befriends them', async () => {
      const olena = await registerUser(t);
      const actor = actorUri(t, olena);
      await hideProfile(olena);

      await ask(olena, handle()).expect(200);
      const follow = await sent(olena, 'Follow');
      expect(
        await deliver(
          t,
          remote,
          inbox(olena),
          remoteActivity(remote, 'Accept', follow.id),
        ),
      ).toBe(202);
      // Their follow back answers the request: taken, and accepted.
      const back = remoteActivity(remote, 'Follow', actor);
      expect(await deliver(t, remote, inbox(olena), back)).toBe(202);
      const accept = await sent(
        olena,
        'Accept',
        (a) => (a.object as { id?: string })?.id === back.id,
      );
      expect(accept.object).toMatchObject({ type: 'Follow', id: back.id });
      expect(await followsWith(olena)).toEqual([
        { side: 'mine', status: 'accepted', uri: follow.id },
        { side: 'theirs', status: 'accepted', uri: back.id },
      ]);
    });

    it('takes no request from another server for a user whose profile is for signed-in people only, once theirs is withdrawn', async () => {
      const olena = await registerUser(t);
      await hideProfile(olena);
      // Their request was there when the Follow came, and is gone by the
      // time it is stored.
      vi.spyOn(
        t.app.get(InboxHandlers) as unknown as {
          answers: () => Promise<boolean>;
        },
        'answers',
      ).mockResolvedValue(true);
      const ignored = vi.spyOn(t.app.get(InboxHandlers), 'ignore');
      const back = remoteActivity(remote, 'Follow', actorUri(t, olena));
      expect(await deliver(t, remote, inbox(olena), back)).toBe(202);
      await until(async () => ignored.mock.calls.length > 0);

      expect(ignored).toHaveBeenCalledWith(
        expect.objectContaining({ id: new URL(back.id) }),
        'its object is no actor here',
      );
      expect(await followsWith(olena)).toEqual([]);
    });

    it('accepts a request from another server once the user’s profile is for signed-in people only, and tells that server', async () => {
      const olena = await registerUser(t);
      const theirs = await asked(olena);
      await hideProfile(olena);

      await acceptRemote(olena);
      const accept = await sent(olena, 'Accept');
      expect(accept.object).toMatchObject({ id: theirs.id });
      const follow = await sent(olena, 'Follow');
      // Hiding her profile may be told too, if they follow her by then.
      expect(sentBy(olena).filter((a) => a.type !== 'Update')).toEqual([
        accept,
        follow,
      ]);
    });

    it('still ends a friendship on another server once the user hides their profile, and tells that server', async () => {
      const olena = await registerUser(t);
      const actor = actorUri(t, olena);
      const { follow, back } = await befriendRemote(t, olena, remote);
      await sent(
        olena,
        'Accept',
        (a) => (a.object as { id?: string })?.id === back,
      );
      await hideProfile(olena);

      await http()
        .delete(`/api/v1/friends/${path()}`)
        .set(olena.auth)
        .expect(204);
      const undo = await sent(olena, 'Undo');
      const reject = await sent(olena, 'Reject');
      expect(undo.object).toMatchObject({
        type: 'Follow',
        id: follow,
        actor,
        object: remote.actorId,
      });
      expect(reject.object).toMatchObject({
        type: 'Follow',
        id: back,
        actor: remote.actorId,
        object: actor,
      });
      expect(await followsWith(olena)).toEqual([]);
    });

    it('still takes back and turns down requests on another server once the user hides their profile', async () => {
      const olena = await registerUser(t);
      await ask(olena, handle()).expect(200);
      const follow = await sent(olena, 'Follow');
      const petro = await registerUser(t);
      const theirs = await asked(petro);
      await hideProfile(olena);
      await hideProfile(petro);

      await http()
        .delete(`/api/v1/friends/requests/${path()}`)
        .query({ direction: 'outgoing' })
        .set(olena.auth)
        .expect(204);
      const undo = await sent(olena, 'Undo');
      expect(undo.object).toMatchObject({ type: 'Follow', id: follow.id });
      await http()
        .delete(`/api/v1/friends/requests/${path()}`)
        .query({ direction: 'incoming' })
        .set(petro.auth)
        .expect(204);
      const reject = await sent(petro, 'Reject');
      expect(reject.object).toMatchObject({ type: 'Follow', id: theirs.id });
    });

    it('still takes an Undo from another server once the user hides their profile, and tells it the user’s follow is gone', async () => {
      const olena = await registerUser(t);
      const actor = actorUri(t, olena);
      const { follow, back } = await befriendRemote(t, olena, remote);
      await sent(
        olena,
        'Accept',
        (a) => (a.object as { id?: string })?.id === back,
      );
      await hideProfile(olena);

      // At the user's own inbox, which stays for what ends a friendship.
      expect(
        await deliver(
          t,
          remote,
          inbox(olena),
          remoteActivity(remote, 'Undo', {
            id: back,
            type: 'Follow',
            actor: remote.actorId,
            object: actor,
          }),
        ),
      ).toBe(202);
      await until(async () => (await followsWith(olena)).length === 0);
      const undo = await sent(olena, 'Undo');
      expect(undo.object).toMatchObject({
        type: 'Follow',
        id: follow,
        actor,
        object: remote.actorId,
      });
      expect((await friends(olena)).body.items).toEqual([]);
    });
  });
});
