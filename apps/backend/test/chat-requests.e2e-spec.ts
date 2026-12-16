import { randomUUID } from 'node:crypto';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  type ConversationView,
  Device,
  type Person,
} from './support/e2ee-device.js';

describe('Chat requests and blocks (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();
  const name = (person: Person) => person.account.username;
  const eventually = <T>(check: () => Promise<T>) =>
    vi.waitFor(check, { timeout: 5000, interval: 50 });

  const befriend = async (a: Person, b: Person) => {
    await http()
      .post('/api/v1/friends/requests')
      .set(a.auth)
      .send({ address: name(b) })
      .expect(200);
    await http()
      .post(`/api/v1/friends/requests/${name(a)}/accept`)
      .set(b.auth)
      .expect(200);
  };

  const device = async () => Device.setUp(t, await registerUser(t));
  const texts = (rows: Awaited<ReturnType<Device['read']>>) =>
    rows.map((row) => row.payload?.text ?? null);

  const list = async (by: Device, which: 'chats' | 'requests') =>
    (
      await http()
        .get('/api/v1/conversations')
        .query({ list: which })
        .set(by.person.auth)
        .expect(200)
    ).body.items as ConversationView[];
  const view = async (by: Device, id: string) =>
    (
      await http()
        .get(`/api/v1/conversations/${id}`)
        .set(by.person.auth)
        .expect(200)
    ).body as ConversationView;
  const unread = async (by: Device) =>
    (
      await http()
        .get('/api/v1/conversations/unread-count')
        .set(by.person.auth)
        .expect(200)
    ).body as { messages: number; requests: number };
  /** A send as the API answers it, whatever the status. */
  const post = async (by: Device, id: string, text: string, more = {}) =>
    http()
      .post(`/api/v1/conversations/${id}/messages`)
      .set(by.person.auth)
      .send({ ...(await by.seal(id, text)), ...more });
  const answer = (by: Device, id: string, how: 'accept' | 'decline') =>
    http().post(`/api/v1/conversations/${id}/${how}`).set(by.person.auth);
  const block = (by: Device, handle: string) =>
    http().put(`/api/v1/blocks/${handle}`).set(by.person.auth);
  const unblock = (by: Device, handle: string) =>
    http().delete(`/api/v1/blocks/${handle}`).set(by.person.auth);
  const blocks = (by: Device) =>
    http().get('/api/v1/blocks').set(by.person.auth).expect(200);

  /** Carol writes to Alice, who is not her friend: `count` messages. */
  const request = async (count: number) => {
    const [carol, alice] = [await device(), await device()];
    const { id } = await carol.open(name(alice.person));
    for (let n = 1; n <= count; n++) await carol.send(id, `лист ${n}`);
    return { carol, alice, id };
  };

  it('a stranger`s first message opens a request, apart from chats', async () => {
    const [carol, alice] = [await device(), await device()];

    const opened = await carol.open(name(alice.person));
    expect(opened.state).toBe('request_sent');
    // Nothing is said yet: nothing to answer.
    expect(await list(alice, 'requests')).toEqual([]);
    expect(await unread(alice)).toEqual({ messages: 0, requests: 0 });

    await carol.send(opened.id, 'Добрий день! Ми бачилися на конференції.');
    await carol.send(opened.id, 'Це Карол.');

    const requests = await list(alice, 'requests');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      id: opened.id,
      state: 'request_received',
      with: { username: name(carol.person) },
      unreadCount: 2,
    });
    expect(await list(alice, 'chats')).toEqual([]);
    expect(await unread(alice)).toEqual({ messages: 0, requests: 1 });
    // For who asked, it is a chat that waits.
    expect(await list(carol, 'chats')).toMatchObject([
      { id: opened.id, state: 'request_sent' },
    ]);
    expect(await list(carol, 'requests')).toEqual([]);
    // Alice reads the request before she answers it.
    expect(texts(await alice.read(opened.id))).toEqual([
      'Це Карол.',
      'Добрий день! Ми бачилися на конференції.',
    ]);
  });

  it('friends skip the request', async () => {
    const [alice, bob] = [await device(), await device()];
    await befriend(alice.person, bob.person);

    const opened = await alice.open(name(bob.person));

    expect(opened.state).toBe('accepted');
    expect((await view(bob, opened.id)).state).toBe('accepted');
  });

  it('a request holds 5 messages and no files until it is answered', async () => {
    const { carol, alice, id } = await request(4);

    const files = await post(carol, id, 'з файлом', {
      attachmentIds: [randomUUID()],
    });
    expect(files.status).toBe(403);
    expect(files.body.errorCode).toBe('CHAT_REQUEST_NO_FILES');
    expect((await post(carol, id, 'лист 5')).status).toBe(201);
    const sixth = await post(carol, id, 'лист 6');
    expect(sixth.status).toBe(403);
    expect(sixth.body.errorCode).toBe('CHAT_REQUEST_LIMIT');

    expect(await alice.read(id)).toHaveLength(5);
    expect((await list(alice, 'requests'))[0].unreadCount).toBe(5);
  });

  describe('accepting', () => {
    const acceptedForBoth = async (
      carol: Device,
      alice: Device,
      id: string,
    ) => {
      expect((await view(carol, id)).state).toBe('accepted');
      expect((await view(alice, id)).state).toBe('accepted');
      expect(await list(alice, 'requests')).toEqual([]);
      expect(await list(alice, 'chats')).toMatchObject([{ id }]);
      // The cap is gone.
      expect((await post(carol, id, 'лист 6')).status).toBe(201);
    };

    it('by the button', async () => {
      const { carol, alice, id } = await request(5);

      const accepted = await answer(alice, id, 'accept').expect(200);

      expect(accepted.body).toMatchObject({ id, state: 'accepted' });
      expect(accepted.body).toEqual(await view(alice, id));
      // What waited in the request is unread in a chat now.
      expect(await unread(alice)).toEqual({ messages: 5, requests: 0 });
      await acceptedForBoth(carol, alice, id);
      // Again changes nothing, whoever asks.
      await answer(alice, id, 'accept').expect(200);
      await answer(carol, id, 'accept').expect(200);
    });

    it('by answering', async () => {
      const { carol, alice, id } = await request(5);

      await alice.send(id, 'Так, пам’ятаю!');

      await acceptedForBoth(carol, alice, id);
      expect(texts(await carol.read(id, { limit: 2 }))).toEqual([
        'лист 6',
        'Так, пам’ятаю!',
      ]);
    });

    it('by becoming friends', async () => {
      const { carol, alice, id } = await request(5);

      await befriend(carol.person, alice.person);

      await eventually(async () =>
        expect((await view(alice, id)).state).toBe('accepted'),
      );
      await acceptedForBoth(carol, alice, id);
    });

    it('only who was asked answers a request', async () => {
      const { carol, alice, id } = await request(1);
      const outsider = await device();

      for (const how of ['accept', 'decline'] as const) {
        const refused = await answer(carol, id, how).expect(403);
        expect(refused.body.errorCode).toBe('FORBIDDEN');
        const unknown = await answer(outsider, id, how).expect(404);
        expect(unknown.body.errorCode).toBe('CONVERSATION_NOT_FOUND');
        await http().post(`/api/v1/conversations/${id}/${how}`).expect(401);
      }
      expect((await view(alice, id)).state).toBe('request_received');
      // What is accepted is not declined afterwards.
      await answer(alice, id, 'accept').expect(200);
      await answer(alice, id, 'decline').expect(403);
      expect((await view(alice, id)).state).toBe('accepted');
    });
  });

  it('declining hides a request for good, and who asked is not told', async () => {
    const { carol, alice, id } = await request(2);

    await answer(alice, id, 'decline').expect(204);
    await answer(alice, id, 'decline').expect(204);

    expect(await list(alice, 'requests')).toEqual([]);
    expect(await list(alice, 'chats')).toEqual([]);
    expect(await unread(alice)).toEqual({ messages: 0, requests: 0 });
    expect(await alice.open(name(carol.person))).toMatchObject({
      id,
      state: 'declined',
      lastMessageId: null,
      unreadCount: 0,
    });
    expect(await alice.read(id)).toEqual([]);

    // For Carol it still waits, within the same 5 messages.
    expect((await view(carol, id)).state).toBe('request_sent');
    expect(texts(await carol.read(id))).toEqual(['лист 2', 'лист 1']);
    for (const text of ['лист 3', 'лист 4', 'лист 5'])
      expect((await post(carol, id, text)).status).toBe(201);
    const over = await post(carol, id, 'лист 6');
    expect(over.body.errorCode).toBe('CHAT_REQUEST_LIMIT');
    expect(await alice.read(id)).toEqual([]);
    expect(await list(alice, 'requests')).toEqual([]);
    expect(await unread(alice)).toEqual({ messages: 0, requests: 0 });

    // Only Alice reopens it, by writing: accepted at once.
    await alice.send(id, 'Вибачте, не одразу впізнала.');
    expect((await view(alice, id)).state).toBe('accepted');
    expect((await view(carol, id)).state).toBe('accepted');
    // What was declined stays gone for her.
    expect(texts(await alice.read(id))).toEqual([
      'Вибачте, не одразу впізнала.',
    ]);
    expect(texts(await carol.read(id, { limit: 2 }))).toEqual([
      'Вибачте, не одразу впізнала.',
      'лист 5',
    ]);
    await carol.send(id, 'Нічого страшного!');
    expect(texts(await alice.read(id))).toEqual([
      'Нічого страшного!',
      'Вибачте, не одразу впізнала.',
    ]);
  });

  describe('blocks', () => {
    it('a block stops messages both ways, and the blocked person is not told', async () => {
      const [alice, bob, dan] = [
        await device(),
        await device(),
        await device(),
      ];
      await befriend(alice.person, bob.person);
      const { id } = await alice.open(name(bob.person));
      await alice.send(id, 'до');
      await bob.send(id, 'теж до');

      await block(alice, name(bob.person)).expect(204);
      await block(alice, name(bob.person)).expect(204);
      await block(alice, name(dan.person)).expect(204);

      const mine = (await blocks(alice)).body;
      expect(mine.nextCursor).toBeNull();
      expect(
        mine.items.map(
          (item: { actor: { username: string } }) => item.actor.username,
        ),
      ).toEqual([name(dan.person), name(bob.person)]);
      expect(mine.items[0].createdAt).toEqual(expect.any(String));
      expect((await blocks(bob)).body.items).toEqual([]);

      // As if she had never turned messages on.
      const keys = await http()
        .get(`/api/v1/e2ee/keys/${name(alice.person)}`)
        .set(bob.person.auth)
        .expect(404);
      expect(keys.body.errorCode).toBe('E2EE_NOT_AVAILABLE');
      const opened = await http()
        .post('/api/v1/conversations')
        .set(dan.person.auth)
        .send({ handle: name(alice.person) })
        .expect(404);
      expect(opened.body.errorCode).toBe('E2EE_NOT_AVAILABLE');

      // Bob's message is taken, and stays with him.
      await bob.send(id, 'під час');
      expect(texts(await bob.read(id))).toEqual(['під час', 'теж до', 'до']);
      expect(texts(await alice.read(id))).toEqual(['теж до', 'до']);
      expect(await unread(alice)).toEqual({ messages: 1, requests: 0 });
      const refused = await post(alice, id, 'ні');
      expect(refused.status).toBe(403);
      expect(refused.body.errorCode).toBe('MESSAGES_BLOCKED_BY_YOU');
      expect((await view(alice, id)).blockedByMe).toBe(true);
      expect((await view(bob, id)).blockedByMe).toBe(false);

      await unblock(alice, name(bob.person)).expect(204);
      await unblock(alice, name(bob.person)).expect(204);

      expect(
        (await blocks(alice)).body.items.map(
          (item: { actor: { username: string } }) => item.actor.username,
        ),
      ).toEqual([name(dan.person)]);
      expect((await view(alice, id)).blockedByMe).toBe(false);
      await bob.send(id, 'після');
      await alice.send(id, 'бачу');
      // What was sent during the block never arrives.
      expect(texts(await alice.read(id))).toEqual([
        'бачу',
        'після',
        'теж до',
        'до',
      ]);
      expect(texts(await bob.read(id))).toEqual([
        'бачу',
        'після',
        'під час',
        'теж до',
        'до',
      ]);
    });

    it('blocking who sent a request removes it, also after the block is taken back', async () => {
      const { carol, alice, id } = await request(1);

      await block(alice, name(carol.person)).expect(204);

      expect(await list(alice, 'requests')).toEqual([]);
      expect(await unread(alice)).toEqual({ messages: 0, requests: 0 });
      expect((await view(alice, id)).state).toBe('declined');
      await unblock(alice, name(carol.person)).expect(204);
      expect(await list(alice, 'requests')).toEqual([]);
      // Carol knows of none of it.
      expect((await view(carol, id)).state).toBe('request_sent');
      expect((await post(carol, id, 'лист 2')).status).toBe(201);
      expect(await alice.read(id)).toEqual([]);
    });

    it('pages through the blocked, and refuses a handle that is nobody`s or the user`s own', async () => {
      const alice = await device();
      const others = [await device(), await device(), await device()];
      for (const other of others)
        await block(alice, name(other.person)).expect(204);
      const page = async (query: object) =>
        (
          await http()
            .get('/api/v1/blocks')
            .query(query)
            .set(alice.person.auth)
            .expect(200)
        ).body as {
          items: { actor: { username: string } }[];
          nextCursor: string | null;
        };

      const first = await page({ limit: 2 });
      const second = await page({ limit: 2, cursor: first.nextCursor });
      expect(
        [...first.items, ...second.items].map((item) => item.actor.username),
      ).toEqual(others.map((other) => name(other.person)).reverse());
      expect(first.nextCursor).toEqual(expect.any(String));
      expect(second.nextCursor).toBeNull();

      const self = await block(alice, name(alice.person)).expect(422);
      expect(self.body.errorCode).toBe('BLOCK_SELF');
      const nobody = await block(alice, 'nobody_by_this_name').expect(404);
      expect(nobody.body.errorCode).toBe('PROFILE_NOT_FOUND');
      await unblock(alice, 'nobody_by_this_name').expect(404);
      await http().get('/api/v1/blocks').expect(401);
      await http()
        .put(`/api/v1/blocks/${name(alice.person)}`)
        .expect(401);
    });
  });
});
