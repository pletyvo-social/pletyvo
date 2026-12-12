import { ActivityLog } from '../src/common/activity-log.js';
import { InstanceUrls } from '../src/instance/instance-urls.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';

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

  it('refuses oneself, unknown people and other servers', async () => {
    const olena = await registerUser(t);
    await ask(olena, name(olena))
      .expect(422)
      .expect((res) => expect(res.body.errorCode).toBe('FRIEND_SELF'));
    await ask(olena, 'nobody_here_at_all')
      .expect(404)
      .expect((res) => expect(res.body.errorCode).toBe('PROFILE_NOT_FOUND'));
    await ask(olena, '@olena@elsewhere.example')
      .expect(422)
      .expect((res) =>
        expect(res.body.errorCode).toBe('REMOTE_FRIENDS_UNSUPPORTED'),
      );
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
});
