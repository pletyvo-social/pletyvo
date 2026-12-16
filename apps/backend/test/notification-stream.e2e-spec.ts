import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { EventReader } from './support/event-reader.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

describe('Notification stream (e2e)', () => {
  let t: TestApp;
  let base: string;
  const readers: EventReader[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    await t.app.listen(0, '127.0.0.1');
    const { port } = (
      t.app.getHttpServer() as unknown as Server
    ).address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await Promise.all(readers.map((reader) => reader.close()));
    await t.app.close();
  });

  const open = async (person: Person) => {
    const reader = await EventReader.open(base, person.access);
    readers.push(reader);
    return reader;
  };

  it('sends new notifications, and what another tab read', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const stream = await open(ivan);
    expect(stream.response.status).toBe(200);
    expect(stream.response.headers.get('content-type')).toMatch(
      /^text\/event-stream/,
    );
    expect(stream.response.headers.get('x-accel-buffering')).toBe('no');

    await t
      .http()
      .post('/api/v1/friends/requests')
      .set(olena.auth)
      .send({ address: ivan.account.username })
      .expect(200);
    const { data } = await stream.next((e) => e.event === 'notification');
    expect(data).toMatchObject({
      type: 'friend_request',
      actors: [{ username: olena.account.username }],
      read: false,
    });

    const id = (data as { id: string }).id;
    await t
      .http()
      .post(`/api/v1/notifications/${id}/read`)
      .set(ivan.auth)
      .expect(204);
    expect(await stream.next((e) => e.event === 'read')).toEqual({
      event: 'read',
      data: { id },
    });

    await t
      .http()
      .post('/api/v1/notifications/read-all')
      .set(ivan.auth)
      .send({ upTo: id })
      .expect(204);
    expect(await stream.next((e) => e.event === 'read')).toEqual({
      event: 'read',
      data: { upTo: id },
    });
  });

  it('tells the other tabs which line was dismissed, not that it was read', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const stream = await open(ivan);
    await t
      .http()
      .post('/api/v1/friends/requests')
      .set(olena.auth)
      .send({ address: ivan.account.username })
      .expect(200);
    const { data } = await stream.next((e) => e.event === 'notification');
    const id = (data as { id: string }).id;

    await t
      .http()
      .delete(`/api/v1/notifications/${id}`)
      .set(ivan.auth)
      .expect(204);
    expect(
      await stream.next((e) => e.event === 'dismissed' || e.event === 'read'),
    ).toEqual({ event: 'dismissed', data: { id } });
  });

  it('says when a notification was taken back', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const stream = await open(ivan);
    await t
      .http()
      .post('/api/v1/friends/requests')
      .set(olena.auth)
      .send({ address: ivan.account.username })
      .expect(200);
    await stream.next((e) => e.event === 'notification');

    await t
      .http()
      .delete(`/api/v1/friends/requests/${ivan.account.username}`)
      .set(olena.auth)
      .expect(204);
    expect(await stream.next((e) => e.event === 'removed')).toEqual({
      event: 'removed',
      data: {},
    });
  });

  it('tells who started or stopped moderating a group to count again', async () => {
    const owner = await registerUser(t);
    const ivan = await registerUser(t);
    const slug = `g_${randomBytes(4).toString('hex')}`;
    await t
      .http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: 'Group', joinPolicy: 'open' })
      .expect(201);
    await t
      .http()
      .post(`/api/v1/groups/${slug}/join`)
      .set(ivan.auth)
      .expect(200);
    const setRole = (role: string) =>
      t
        .http()
        .patch(`/api/v1/groups/${slug}/members/${ivan.account.username}`)
        .set(owner.auth)
        .send({ role })
        .expect(200);
    const stream = await open(ivan);
    const removed = () => stream.next((e) => e.event === 'removed');

    // Requests to join show to him now, and are hidden again.
    await setRole('moderator');
    expect(await removed()).toEqual({ event: 'removed', data: {} });
    await setRole('member');
    await removed();

    // Still moderating: nothing changes for him.
    await setRole('admin');
    await removed();
    await setRole('moderator');
    await expect(
      stream.next((e) => e.event === 'removed', 300),
    ).rejects.toThrow('No such event in time');

    // Leaving as a moderator.
    await t
      .http()
      .post(`/api/v1/groups/${slug}/leave`)
      .set(ivan.auth)
      .expect(204);
    await removed();
  });

  it("sends nothing of another person's", async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const petro = await registerUser(t);
    const olenas = await open(olena);
    const ivans = await open(ivan);
    await t
      .http()
      .post('/api/v1/friends/requests')
      .set(petro.auth)
      .send({ address: ivan.account.username })
      .expect(200);
    await ivans.next((e) => e.event === 'notification');
    await expect(
      olenas.next(() => true, 300),
      'Olena got an event meant for Ivan',
    ).rejects.toThrow('No such event in time');
  });

  it('ends when the access token expires', async () => {
    const ivan = await registerUser(t);
    // Minted now, the token is good for ACCESS_TOKEN_TTL (15 minutes): one
    // second of it is left.
    t.clock.advance(15 * 60 * 1000 - 1000);
    const stream = await open(ivan);
    expect(stream.response.status).toBe(200);
    await stream.end(4000);
  });

  it('is for signed-in people only', async () => {
    const response = await fetch(`${base}/api/v1/notifications/stream`);
    expect(response.status).toBe(401);
  });

  it('lets the app shut down with a stream open', async () => {
    const own = await createTestApp();
    await own.app.listen(0, '127.0.0.1');
    const { port } = (
      own.app.getHttpServer() as unknown as Server
    ).address() as AddressInfo;
    const ivan = await registerUser(own);
    const stream = await EventReader.open(
      `http://127.0.0.1:${port}`,
      ivan.access,
    );
    expect(stream.response.status).toBe(200);
    await own.app.close();
    await stream.end(2000);
  });
});
