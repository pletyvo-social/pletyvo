import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { getQueueToken } from '@nestjs/bullmq';
import { toBase64Url } from '@pletyvo/e2ee';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshCookie } from '../src/auth/refresh-cookie.js';
import { PushSubscription } from '../src/notifications/push-subscription.entity.js';
import {
  PUSH_QUEUE,
  PushSubscriptionsService,
} from '../src/notifications/push-subscriptions.service.js';
import { User } from '../src/users/user.entity.js';
import {
  createTestApp,
  newAccount,
  registerUser,
  type TestApp,
} from './support/app.js';
import { Device, type Person } from './support/e2ee-device.js';
import { EventReader } from './support/event-reader.js';
import { FakeBrowser, FakePushService, TEST_VAPID } from './support/push.js';

describe('Live events and push for messages (e2e)', () => {
  let t: TestApp;
  let base: string;
  const service = new FakePushService();
  const readers: EventReader[] = [];
  let browsers = 0;

  beforeAll(async () => {
    await service.start();
    t = await createTestApp({ vapid: TEST_VAPID });
    await t.app.listen(0, '127.0.0.1');
    const { port } = (
      t.app.getHttpServer() as unknown as Server
    ).address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await Promise.all(readers.map((reader) => reader.close()));
    await t.app.close();
    await service.stop();
  });

  const http = () => t.http();
  const name = (person: Person) => person.account.username;
  const eventually = <T>(check: () => T | Promise<T>) =>
    vi.waitFor(check, { timeout: 5000, interval: 50 });

  const device = async (locale: 'en' | 'uk' = 'en') =>
    Device.setUp(
      t,
      await registerUser(t, { ...newAccount(), locale } as ReturnType<
        typeof newAccount
      >),
    );
  /** A tab of the person's, listening. */
  const tab = async (of: Device) => {
    const reader = await EventReader.open(base, of.person.access);
    readers.push(reader);
    // Subscribed: nothing sent from here on is missed.
    expect(reader.response.status).toBe(200);
    return reader;
  };
  /** A browser of the person's that takes push. */
  const browser = async (of: Device) => {
    browsers += 1;
    const taking = new FakeBrowser(`${service.base}/push/${browsers}`);
    await http()
      .post('/api/v1/auth/push-subscription')
      .set(of.person.auth)
      .set('Origin', t.origin)
      .set('Cookie', `${t.app.get(RefreshCookie).name}=${of.person.refresh}`)
      .send(taking.subscription())
      .expect(204);
    return taking;
  };
  /** What the browser was pushed so far, as it reads it. */
  const pushed = (to: FakeBrowser) =>
    service
      .to(new URL(to.endpoint).pathname)
      .map(({ body }) => to.decrypt(body) as Record<string, unknown>);
  /** The browser's pushes once it has `count` of them. */
  const pushes = (to: FakeBrowser, count: number) =>
    eventually(() => {
      const got = pushed(to);
      expect(got).toHaveLength(count);
      return got;
    });
  /**
   * Someone new asks `whom` to be friends, and that push has reached
   * `browserOf` them with nothing left in the queue: what a message before
   * it would have pushed is there by now too.
   */
  const afterAnotherPush = async (whom: Device, to: FakeBrowser) => {
    const before = pushed(to).filter(
      (push) => push.type === 'friend_request',
    ).length;
    const asker = await registerUser(t);
    await http()
      .post('/api/v1/friends/requests')
      .set(asker.auth)
      .send({ address: name(whom.person) })
      .expect(200);
    const queue: Queue = t.app.get(getQueueToken(PUSH_QUEUE));
    await eventually(async () => {
      expect(
        pushed(to).filter((push) => push.type === 'friend_request'),
      ).toHaveLength(before + 1);
      const counts = await queue.getJobCounts('waiting', 'active', 'delayed');
      expect(counts).toEqual({ waiting: 0, active: 0, delayed: 0 });
    });
  };
  const befriend = async (a: Device, b: Device) => {
    await http()
      .post('/api/v1/friends/requests')
      .set(a.person.auth)
      .send({ address: name(b.person) })
      .expect(200);
    await http()
      .post(`/api/v1/friends/requests/${name(a.person)}/accept`)
      .set(b.person.auth)
      .expect(200);
  };
  /** Two friends and their conversation, which needs no request. */
  const friends = async (locale: 'en' | 'uk' = 'en') => {
    const alice = await device();
    const bob = await device(locale);
    await befriend(alice, bob);
    const { id } = await alice.open(name(bob.person));
    return { alice, bob, id };
  };
  const markRead = (by: Device, id: string, upTo: string) =>
    http()
      .post(`/api/v1/conversations/${id}/read`)
      .set(by.person.auth)
      .send({ upTo })
      .expect(204);
  /** The next event of the kind, with what it carries. */
  const next = (stream: EventReader, event: string) =>
    stream.next((e) => e.event === event);

  it('tells both people`s tabs of a new key, a message and its deletion', async () => {
    const { alice, bob, id } = await friends();
    const hers = await tab(alice);
    const his = await tab(bob);

    const sent = await alice.send(id, 'привіт');
    expect(await next(his, 'chat_key')).toEqual({
      event: 'chat_key',
      data: { conversationId: id, keyId: sent.keyId },
    });
    const told = {
      event: 'message',
      data: { conversationId: id, messageId: sent.id },
    };
    expect(await next(his, 'message')).toEqual(told);
    // Her other tabs show what she sent from this one.
    expect(await next(hers, 'message')).toEqual(told);

    await http()
      .delete(`/api/v1/conversations/${id}/messages/${sent.id}`)
      .set(alice.person.auth)
      .expect(204);
    const deleted = {
      event: 'message_deleted',
      data: { conversationId: id, messageId: sent.id },
    };
    expect(await next(his, 'message_deleted')).toEqual(deleted);
    expect(await next(hers, 'message_deleted')).toEqual(deleted);

    const again = await alice.send(id, 'ще раз', { newKey: true });
    expect(again.keyId).not.toBe(sent.keyId);
    expect(await next(his, 'chat_key')).toEqual({
      event: 'chat_key',
      data: { conversationId: id, keyId: again.keyId },
    });
  });

  it('tells a person`s other tabs how far they read, and not the other person', async () => {
    const { alice, bob, id } = await friends();
    const sent = await bob.send(id, 'прочитай');
    const hers = await tab(alice);
    const his = await tab(bob);

    await markRead(alice, id, sent.id);
    expect(await next(hers, 'messages_read')).toEqual({
      event: 'messages_read',
      data: { conversationId: id, upTo: sent.id },
    });

    // What he hears next is her answer: nothing of her reading came before.
    const answer = await alice.send(id, 'прочитала');
    expect(await his.next(() => true)).toEqual({
      event: 'message',
      data: { conversationId: id, messageId: answer.id },
    });
  });

  it('a stranger`s first message is a request, pushed once; the next ones only reach the stream', async () => {
    const alice = await device();
    const bob = await device();
    const his = await tab(bob);
    const phone = await browser(bob);
    const { id } = await alice.open(name(bob.person));

    const first = await alice.send(id, 'добрий день');
    expect(await next(his, 'chat_request')).toEqual({
      event: 'chat_request',
      data: { conversationId: id },
    });
    expect(await next(his, 'message')).toEqual({
      event: 'message',
      data: { conversationId: id, messageId: first.id },
    });
    const { body: asBob } = await http()
      .get(`/api/v1/conversations/${id}`)
      .set(bob.person.auth)
      .expect(200);
    expect(await pushes(phone, 1)).toEqual([
      {
        id,
        type: 'message',
        // She has set no name to show: her handle says who and from where.
        title: asBob.with.handle,
        body: 'Wants to write to you',
        url: `/messages/${id}`,
        tag: `message:${id}`,
        // A request that waits is no unread message.
        unread: 0,
      },
    ]);
    expect(asBob.with.handle).toMatch(
      new RegExp(`^@${name(alice.person)}@[^@]+$`),
    );

    const second = await alice.send(id, 'ви тут?');
    expect(await next(his, 'message')).toEqual({
      event: 'message',
      data: { conversationId: id, messageId: second.id },
    });
    await afterAnotherPush(bob, phone);
    expect(pushed(phone).map((push) => push.type)).toEqual([
      'message',
      'friend_request',
    ]);
  });

  it('tells who asked that their request was accepted', async () => {
    const alice = await device();
    const bob = await device();
    const { id } = await alice.open(name(bob.person));
    await alice.send(id, 'можна?');
    const hers = await tab(alice);
    const his = await tab(bob);

    await http()
      .post(`/api/v1/conversations/${id}/accept`)
      .set(bob.person.auth)
      .expect(200);
    const accepted = { event: 'chat_accepted', data: { conversationId: id } };
    expect(await next(hers, 'chat_accepted')).toEqual(accepted);
    // His other tabs move it from the requests to the chats.
    expect(await next(his, 'chat_accepted')).toEqual(accepted);
  });

  it('tells nothing to who blocked the sender, and pushes nothing', async () => {
    const { alice, bob, id } = await friends();
    // Her device has his keys from here on: nobody gets those of who blocked them.
    await alice.send(id, 'до');
    await http()
      .put(`/api/v1/blocks/${name(alice.person)}`)
      .set(bob.person.auth)
      .expect(204);
    const his = await tab(bob);
    const phone = await browser(bob);

    // To her it looks sent.
    await alice.send(id, 'ти мене чуєш?');
    await afterAnotherPush(bob, phone);
    expect(pushed(phone).map((push) => push.type)).toEqual(['friend_request']);
    // The first thing his tab heard is that friend request.
    expect(await his.next(() => true)).toMatchObject({
      event: 'notification',
      data: { type: 'friend_request' },
    });
  });

  it('tells nothing of a reaction to a message kept from who blocked its sender, after the block too', async () => {
    const { alice, bob, id } = await friends();
    const before = await alice.send(id, 'до');
    await http()
      .put(`/api/v1/blocks/${name(alice.person)}`)
      .set(bob.person.auth)
      .expect(204);
    const kept = await alice.send(id, 'ти мене чуєш?');
    await http()
      .delete(`/api/v1/blocks/${name(alice.person)}`)
      .set(bob.person.auth)
      .expect(204);
    const his = await tab(bob);
    const reactTo = (message: { id: string; keyId: string }) =>
      http()
        .put(`/api/v1/conversations/${id}/messages/${message.id}/reaction`)
        .set(alice.person.auth)
        .send({
          keyId: message.keyId,
          ciphertext: toBase64Url(randomBytes(284)),
        })
        .expect(200);

    await reactTo(kept);
    // Then one to a message he has: the first reaction his tab hears.
    await reactTo(before);
    expect(await next(his, 'message_reaction')).toEqual({
      event: 'message_reaction',
      data: { conversationId: id, messageId: before.id },
    });
  });

  it('tells who blocked the reactor that the reaction they saw was taken back, when it is changed', async () => {
    const { alice, bob, id } = await friends();
    const sent = await alice.send(id, 'реагуй');
    const reactAs = (ciphertext: string) =>
      http()
        .put(`/api/v1/conversations/${id}/messages/${sent.id}/reaction`)
        .set(bob.person.auth)
        .send({ keyId: sent.keyId, ciphertext })
        .expect(200);
    await reactAs(toBase64Url(randomBytes(284)));
    await http()
      .put(`/api/v1/blocks/${name(bob.person)}`)
      .set(alice.person.auth)
      .expect(204);
    const hers = await tab(alice);

    // Changed while she blocks him: the one she saw goes, the new one is his alone.
    await reactAs(toBase64Url(randomBytes(284)));
    expect(await next(hers, 'message_reaction')).toEqual({
      event: 'message_reaction',
      data: { conversationId: id, messageId: sent.id },
    });
    const of = async (who: Device) =>
      (
        await http()
          .get(`/api/v1/conversations/${id}/messages/${sent.id}/reactions`)
          .set(who.person.auth)
          .expect(200)
      ).body.items as { mine: boolean }[];
    expect(await of(alice)).toEqual([]);
    expect(await of(bob)).toEqual([expect.objectContaining({ mine: true })]);
  });

  it('the push names who wrote and where to read it, in the receiver`s language, and nothing of the message', async () => {
    const { alice, bob, id } = await friends('uk');
    await http()
      .patch('/api/v1/profiles/me')
      .set(alice.person.auth)
      .send({ displayName: 'Аліса Б.' })
      .expect(200);
    const phone = await browser(bob);

    const sent = await alice.send(id, 'таємниця');
    const [request] = await eventually(() => {
      const got = service.to(new URL(phone.endpoint).pathname);
      expect(got).toHaveLength(1);
      return got;
    });
    // Someone waits for an answer; a newer one replaces one not yet received.
    expect(request.headers).toMatchObject({
      urgency: 'high',
      'content-encoding': 'aes128gcm',
      topic: expect.stringMatching(/^[A-Za-z0-9_-]{1,32}$/),
    });
    const push = phone.decrypt(request.body);
    expect(push).toEqual({
      id,
      type: 'message',
      title: 'Аліса Б.',
      body: 'Нове повідомлення',
      url: `/messages/${id}`,
      tag: `message:${id}`,
      // This message, and her friend request in his notifications.
      unread: 2,
    });
    const text = JSON.stringify(push);
    for (const secret of [sent.ciphertext!, sent.keyId, sent.id, 'таємниця'])
      expect(text).not.toContain(secret);
  });

  it('gives push services nothing that ties the people of a conversation together', async () => {
    const { alice, bob, id } = await friends();
    const hers = await browser(alice);
    const his = await browser(bob);
    await alice.send(id, 'один');
    await alice.send(id, 'два');
    await bob.send(id, 'три');
    await pushes(his, 2);
    await pushes(hers, 1);
    const topics = (of: FakeBrowser) =>
      service
        .to(new URL(of.endpoint).pathname)
        .map(({ headers }) => headers.topic);

    // On one device the newer push replaces the older one.
    const [first, second] = topics(his);
    expect(second).toBe(first);
    // The same topic on two would say that their people write to each other.
    expect(topics(hers)).not.toContain(first);
  });

  it('pushes a message only to a browser of the person it is for', async () => {
    const { alice, bob, id } = await friends();
    const carol = await device();
    const hers = await browser(carol);
    const db = t.app.get(DataSource);
    const userOf = (of: Device) =>
      db
        .getRepository(User)
        .findOneByOrFail({ email: of.person.account.email });
    const { id: subscriptionId } = await db
      .getRepository(PushSubscription)
      .findOneByOrFail({ endpoint: hers.endpoint });
    const message = {
      conversationId: id,
      senderActorId: (await userOf(alice)).actorId,
      request: false,
    };
    const push = t.app.get(PushSubscriptionsService);

    // A job for Bob that names Carol's browser sends it nothing.
    const { id: userId } = await userOf(bob);
    await push.deliver({ message, userId, subscriptionId });
    expect(pushed(hers)).toEqual([]);

    await push.deliver({
      message,
      userId: (await userOf(carol)).id,
      subscriptionId,
    });
    expect(pushed(hers)).toHaveLength(1);
  });

  it('pushes no messages to who turned them off; their tabs still hear', async () => {
    const { alice, bob, id } = await friends();
    const settings = () =>
      http().get('/api/v1/notifications/settings').set(bob.person.auth);
    await http()
      .patch('/api/v1/notifications/settings')
      .set(bob.person.auth)
      .send({ mutedTypes: ['message', 'like'] })
      .expect(200, { mutedTypes: ['message', 'like'] });
    await settings().expect(200, { mutedTypes: ['message', 'like'] });
    const his = await tab(bob);
    const phone = await browser(bob);

    const sent = await alice.send(id, 'тихо');
    expect(await next(his, 'message')).toEqual({
      event: 'message',
      data: { conversationId: id, messageId: sent.id },
    });
    await afterAnotherPush(bob, phone);
    expect(pushed(phone).map((push) => push.type)).toEqual(['friend_request']);

    // A request is a message too.
    const carol = await device();
    const asked = await carol.open(name(bob.person));
    await carol.send(asked.id, 'добрий день');
    expect(await next(his, 'chat_request')).toEqual({
      event: 'chat_request',
      data: { conversationId: asked.id },
    });
    await afterAnotherPush(bob, phone);
    expect(pushed(phone).map((push) => push.type)).toEqual([
      'friend_request',
      'friend_request',
    ]);
  });

  it('counts unread notifications and unread messages together for the badge', async () => {
    const alice = await device();
    const bob = await device();
    // Through a request, so that he starts with nothing unread at all.
    const { id } = await alice.open(name(bob.person));
    const first = await alice.send(id, 'можна?');
    await http()
      .post(`/api/v1/conversations/${id}/accept`)
      .set(bob.person.auth)
      .expect(200);
    await markRead(bob, id, first.id);
    const phone = await browser(bob);

    await alice.send(id, 'раз');
    expect((await pushes(phone, 1)).at(-1)).toMatchObject({
      type: 'message',
      unread: 1,
    });

    await afterAnotherPush(bob, phone);
    expect((await pushes(phone, 2)).at(-1)).toMatchObject({
      type: 'friend_request',
      unread: 2,
    });

    await alice.send(id, 'два');
    expect((await pushes(phone, 3)).at(-1)).toMatchObject({
      type: 'message',
      unread: 3,
    });
    // The list of notifications still counts its own only.
    await http()
      .get('/api/v1/notifications/unread-count')
      .set(bob.person.auth)
      .expect(200, { count: 1 });
  });

  it('tells both people`s tabs of a reaction, and pushes nothing', async () => {
    const { alice, bob, id } = await friends();
    const to = await browser(alice);
    const sent = await alice.send(id, 'реагуй');
    const hers = await tab(alice);
    const his = await tab(bob);

    await http()
      .put(`/api/v1/conversations/${id}/messages/${sent.id}/reaction`)
      .set(bob.person.auth)
      .send({ keyId: sent.keyId, ciphertext: toBase64Url(randomBytes(284)) })
      .expect(200);
    const told = {
      event: 'message_reaction',
      data: { conversationId: id, messageId: sent.id },
    };
    expect(await next(hers, 'message_reaction')).toEqual(told);
    expect(await next(his, 'message_reaction')).toEqual(told);

    await http()
      .delete(`/api/v1/conversations/${id}/messages/${sent.id}/reaction`)
      .set(bob.person.auth)
      .expect(200);
    expect(await next(hers, 'message_reaction')).toEqual(told);
    await afterAnotherPush(alice, to);
    expect(pushed(to).map((push) => push.type)).toEqual(['friend_request']);
  });
});
