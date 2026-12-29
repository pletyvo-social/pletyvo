import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  accountRecordToJson,
  encryptFile,
  generateFileKey,
} from '@pletyvo/e2ee';
import { DataSource } from 'typeorm';
import {
  GROUP_SIGNED_OVERHEAD_BYTES,
  KEM_CIPHERTEXT_BYTES,
  PADDING_BUCKETS,
  WRAPPED_KEY_BYTES,
} from '../src/e2ee/e2ee-sizes.js';
import { FederationBlocks } from '../src/federation-blocks/federation-blocks.service.js';
import { RemoteGroupChats } from '../src/federation/remote-group-chats.js';
import {
  GROUP_CHAT_TOLD,
  type GroupChatNotice,
} from '../src/group-chats/group-chat.events.js';
import { GroupMessagesCleanup } from '../src/group-chats/group-messages.cleanup.js';
import { OpaqueFiles } from '../src/media/opaque-files.js';
import { PushSubscriptionsService } from '../src/notifications/push-subscriptions.service.js';
import type { User } from '../src/users/user.entity.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { Device } from './support/e2ee-device.js';
import { GROUPS } from './support/group-device.js';
import {
  befriendRemote,
  remoteHandle,
  signedGet,
  until,
} from './support/remote-friends.js';
import { refusal, RemoteGroupHome } from './support/remote-group-home.js';
import { RemotePletyvo } from './support/remote-pletyvo.js';
import { RemoteServer } from './support/remote-server.js';

/** The server of people who are in a group chat of another server. */
describe('Group chats of other servers, for people here (e2e)', () => {
  let t: TestApp;
  const servers: RemoteServer[] = [];
  const heard: GroupChatNotice[] = [];
  beforeAll(async () => {
    t = await createTestApp();
    t.app
      .get(EventEmitter2)
      .on(GROUP_CHAT_TOLD, (notice: GroupChatNotice) => heard.push(notice));
  });
  beforeEach(() => heard.splice(0));
  afterAll(async () => {
    await Promise.all(servers.map((server) => server.stop()));
    await t.app.close();
  });

  const db = () => t.app.get(DataSource);
  async function server(): Promise<RemoteServer> {
    const remote = await RemoteServer.start();
    servers.push(remote);
    remote.speaksPletyvo();
    return remote;
  }
  const actorId = async (uri: string) =>
    (await db().query('SELECT id FROM actors WHERE uri = $1', [uri]))[0]
      ?.id as string;

  /** Someone here with messages on, asking for their group chats. */
  class Someone {
    constructor(readonly device: Device) {}
    get uri() {
      return this.device.actor;
    }
    get auth() {
      return this.device.person.auth;
    }
    get = (path = '') =>
      t
        .http()
        .get(GROUPS + path)
        .set(this.auth);
    post = (path: string, body: object = {}) =>
      t
        .http()
        .post(GROUPS + path)
        .set(this.auth)
        .send(body);
    put = (path: string, body: object) =>
      t
        .http()
        .put(GROUPS + path)
        .set(this.auth)
        .send(body);
    delete = (path: string) =>
      t
        .http()
        .delete(GROUPS + path)
        .set(this.auth);

    async chats() {
      return (await this.get().expect(200)).body.items as {
        id: string;
        state: string;
        unreadCount: number;
      }[];
    }
    async unread() {
      return (
        await t
          .http()
          .get('/api/v1/conversations/unread-count')
          .set(this.auth)
          .expect(200)
      ).body as { messages: number; groups?: number; invitations?: number };
    }
  }
  const someone = async () =>
    new Someone(await Device.setUp(t, await registerUser(t)));

  /** Someone here, in a group of another server. */
  async function joined() {
    const [bob, home] = await Promise.all([
      someone(),
      server().then((remote) => new RemoteGroupHome(t, remote)),
    ]);
    await home.invite(bob.uri);
    await until(async () => (await bob.chats()).length === 1);
    home.answer('POST', '/join', () => ({
      status: 200,
      body: { at: new Date().toISOString(), chat: home.chat(home.standing()) },
    }));
    await bob.post(`/${home.chatId}/join`).expect(200);
    home.serveChat(home.standing(), [
      home.member(home.server.actorId, 'Oksana there'),
      home.member(bob.uri, 'Whoever'),
    ]);
    home.asked.splice(0);
    heard.splice(0);
    return { bob, home, path: `/${home.chatId}` };
  }

  it('shows an invitation, and joins by a request the person signs', async () => {
    const bob = await someone();
    const home = new RemoteGroupHome(t, await server());
    await home.invite(bob.uri);
    await until(async () => (await bob.chats()).length === 1);

    const [waiting] = (await bob.get().expect(200)).body.items;
    const ownerId = await actorId(home.server.actorId);
    expect(waiting).toMatchObject({
      id: home.chatId,
      groupId: home.groupId,
      state: 'invited',
      // As this server knows them: nothing the other one says of itself.
      owner: { id: ownerId, verified: false, avatar: null },
      invite: { invite: { owner: home.server.actorId }, fromFriend: false },
    });
    expect(await bob.unread()).toMatchObject({ invitations: 1 });
    const me = await actorId(bob.uri);
    const [told] = heard.filter((one) => one.what === 'invited');
    expect(told).toMatchObject({
      chatId: home.chatId,
      actorIds: [me],
      senderActorId: ownerId,
      push: [{ actorId: me }],
    });
    // The owner's server was asked in the person's own name.
    expect(
      home.server.gets.find((one) => one.path === home.path(''))?.signedBy,
    ).toBe(`${bob.uri}#main-key`);

    home.answer('POST', '/join', () => ({
      status: 200,
      body: { at: new Date().toISOString(), chat: home.chat(home.standing()) },
    }));
    const { body: chat } = await bob.post(`/${home.chatId}/join`).expect(200);
    expect(chat).toMatchObject({ state: 'member', roster: 2, invite: null });
    expect(home.asked).toMatchObject([{ signedBy: `${bob.uri}#main-key` }]);
    expect(await bob.unread()).toEqual({ messages: 0, requests: 0 });
  });

  it('says when an invitation is from a friend', async () => {
    const bob = await someone();
    const home = new RemoteGroupHome(t, await server());
    await befriendRemote(t, bob.device.person, home.server);
    await home.invite(bob.uri);
    await until(async () => (await bob.chats()).length === 1);
    const [waiting] = (await bob.get().expect(200)).body.items;
    expect(waiting.invite.fromFriend).toBe(true);
  });

  it('counts what is unread, in the order that server said it', async () => {
    const { bob, home } = await joined();
    const messageId = randomUUID();
    const before = new Date(Date.now() - 60_000).toISOString();
    await home.tell(
      [{ member: bob.uri, now: home.standing({ unreadCount: 2, roster: 3 }) }],
      { what: 'message', messageId, sender: home.server.actorId },
    );
    await until(async () => (await bob.unread()).groups === 2);
    expect(await bob.chats()).toMatchObject([{ unreadCount: 2, roster: 3 }]);
    expect(heard.find((one) => one.what === 'message')).toMatchObject({
      messageId,
      senderActorId: await actorId(home.server.actorId),
      push: [{ actorId: await actorId(bob.uri) }],
    });

    // Said earlier, and come late: what stands stays.
    heard.splice(0);
    await home.tell([{ member: bob.uri, now: home.standing() }], {
      at: before,
    });
    await until(async () => heard.length > 0);
    expect(await bob.unread()).toMatchObject({ messages: 2, groups: 2 });

    await home.tell([{ member: bob.uri, now: null }]);
    await until(async () => (await bob.chats()).length === 0);
    expect(await bob.unread()).toEqual({ messages: 0, requests: 0 });
  });

  it('counts as many unread messages as servers say there are', async () => {
    const { bob, home } = await joined();
    const other = new RemoteGroupHome(t, home.server);
    await other.invite(bob.uri);
    await until(async () => (await bob.chats()).length === 2);
    const most = 2_147_483_647;
    heard.splice(0);
    for (const one of [home, other])
      await one.tell([
        { member: bob.uri, now: one.standing({ unreadCount: most }) },
      ]);
    await until(async () => heard.length === 2);
    expect((await bob.unread()).groups).toBe(2 * most);
  });

  it('pushes an invitation though another person’s can’t be read yet', async () => {
    const [bob, carol] = await Promise.all([someone(), someone()]);
    const home = new RemoteGroupHome(t, await server());
    let reads = 0;
    home.serve('', () =>
      reads++ === 0
        ? {
            at: new Date().toISOString(),
            chat: home.chat(home.invited()),
            members: [],
          }
        : refusal(503, 'DOWN'),
    );
    const tell = () =>
      home.tell(
        [bob, carol].map((one) => ({ member: one.uri, now: home.invited() })),
        { what: 'invited', sender: home.server.actorId },
      );
    await tell();
    await until(async () => reads > 1);
    const id = await actorId(bob.uri);
    await until(async () => heard.length > 0);
    expect(heard[0]).toMatchObject({
      what: 'invited',
      actorIds: [id],
      push: [{ actorId: id }],
    });
    // Taken again, as when it is tried once more: no news to the first.
    home.serveChat(home.invited());
    await tell();
    const other = await actorId(carol.uri);
    await until(async () =>
      heard.some((one) => one.what === 'invited' && one.actorIds[0] === other),
    );
    expect(
      heard.filter((one) => one.what === 'invited' && one.actorIds[0] === id),
    ).toHaveLength(1);
  });

  it('takes no word of a group from anyone but its owner', async () => {
    const { bob, home } = await joined();
    const { neighbourId: by, neighbourKeyId: keyId } = home.server;
    await home.tell([{ member: bob.uri, now: null }], { by, keyId });
    // Nor an owner's of a group nobody here was invited to.
    const other = new RemoteGroupHome(t, home.server);
    await other.tell([{ member: bob.uri, now: other.standing() }]);
    await home.tell([
      { member: bob.uri, now: home.standing({ unreadCount: 7 }) },
    ]);
    await until(async () => (await bob.unread()).groups === 7);
    expect(await bob.chats()).toMatchObject([{ id: home.chatId }]);
  });

  it('takes no invitation for who has no messages on or blocked its owner', async () => {
    const remote = await server();
    const [without, bob] = await Promise.all([registerUser(t), someone()]);
    const uri = bob.uri.replace(
      bob.device.person.account.username,
      without.account.username,
    );
    await t
      .http()
      .put(`/api/v1/blocks/${remoteHandle(remote)}`)
      .set(bob.auth)
      .expect((res) => expect(res.status).toBeLessThan(300));
    const home = new RemoteGroupHome(t, remote);
    await home.invite(uri);
    await home.invite(bob.uri);
    // One after them that is taken, so both were handled.
    const dana = await someone();
    await new RemoteGroupHome(t, remote).invite(dana.uri);
    await until(async () => (await dana.chats()).length === 1);
    expect(
      await db().query('SELECT 1 FROM remote_group_chats WHERE chat_id = $1', [
        home.chatId,
      ]),
    ).toEqual([]);
  });

  it('reads messages there, and names people as this server knows them', async () => {
    const { bob, home, path } = await joined();
    const carol = await someone();
    const from = home.message(home.server.actorId);
    const stranger = `${home.server.origin}/nobody`;
    home.serve('/messages', {
      items: [{ ...home.message(carol.uri), id: randomUUID() }, from],
      hasMore: true,
      people: [
        home.summary(home.server.actorId, 'Remote'),
        home.summary(carol.uri, 'Not her name'),
        home.summary(stranger, 'Gone'),
      ],
    });
    const { body } = await bob
      .get(`${path}/messages?limit=20&before=${from.id}`)
      .expect(200);
    expect(body).toMatchObject({ hasMore: true, items: [{}, from] });
    expect(home.server.gets).toContainEqual({
      path: `${home.path('/messages')}?limit=20&before=${from.id}`,
      signedBy: `${bob.uri}#main-key`,
    });
    const people = new Map(
      (body.people as { url: string }[]).map((one) => [one.url, one]),
    );
    expect(people.get(carol.uri)).toMatchObject({
      id: await actorId(carol.uri),
      username: carol.device.person.account.username,
      avatar: null,
    });
    // Who can't be read here keeps the name that server gave, and no more.
    expect(people.get(stranger)).toMatchObject({
      displayName: 'Gone',
      handle: `@nobody@${new URL(home.server.origin).host}`,
      verified: false,
      avatar: null,
    });
    expect(JSON.stringify(body)).not.toContain('picture.webp');
  });

  it('sends, deletes and reacts there, and hands its refusals on', async () => {
    const { bob, home, path } = await joined();
    const mine = home.message(bob.uri, true);
    home.answer('POST', '/messages', () => ({ status: 200, body: mine }));
    const body = {
      clientId: mine.clientId,
      keyId: mine.keyId,
      // One of the padded sizes.
      ciphertext: randomBytes(
        PADDING_BUCKETS[0] + GROUP_SIGNED_OVERHEAD_BYTES,
      ).toString('base64url'),
      attachmentIds: [],
    };
    const sent = await bob.post(`${path}/messages`, body).expect(200);
    expect(sent.body).toEqual(mine);
    expect(home.asked).toMatchObject([{ path: home.path('/messages'), body }]);

    home.answer('POST', '/messages', () => refusal(409, 'GROUP_CHAT_STALE'));
    const stale = await bob.post(`${path}/messages`, body).expect(409);
    expect(stale.body.errorCode).toBe('GROUP_CHAT_STALE');

    home.answer('DELETE', `/messages/${mine.id}`, () => ({ status: 204 }));
    await bob.delete(`${path}/messages/${mine.id}`).expect(204);
    const reactions = {
      items: [],
      people: [home.summary(bob.uri, 'Whoever')],
    };
    home.answer('DELETE', `/messages/${mine.id}/reaction`, () => ({
      status: 200,
      body: reactions,
    }));
    const { body: left } = await bob
      .delete(`${path}/messages/${mine.id}/reaction`)
      .expect(200);
    expect(left.people).toMatchObject([{ id: await actorId(bob.uri) }]);
  });

  it('says that a server is silent, and keeps the chat', async () => {
    const { bob, home, path } = await joined();
    home.serve('/messages', () => refusal(500, 'INTERNAL'));
    const silent = await bob.get(`${path}/messages`).expect(502);
    expect(silent.body.errorCode).toBe('REMOTE_SERVER_UNREACHABLE');
    expect(silent.body.message).toContain(new URL(home.server.origin).host);
    expect(await bob.chats()).toHaveLength(1);

    // It says they are out: the chat goes, once it says so of the chat itself.
    home.serve('/messages', () => refusal(404, 'GROUP_CHAT_UNAVAILABLE'));
    await bob.get(`${path}/messages`).expect(404);
    expect(await bob.chats()).toHaveLength(1);
    home.serve('', () => refusal(404, 'GROUP_CHAT_UNAVAILABLE'));
    await bob.get(`${path}/messages`).expect(404);
    expect(await bob.chats()).toHaveLength(0);
  });

  it('mutes and reads there, and goes by the answer', async () => {
    const { bob, home, path } = await joined();
    const messageId = randomUUID();
    const push = t.app.get(PushSubscriptionsService) as unknown as {
      groupWanted(userId: string, group: object): Promise<boolean>;
    };
    const [{ id: userId }] = await db().query(
      'SELECT u.id FROM users u JOIN actors a ON a.id = u.actor_id WHERE a.uri = $1',
      [bob.uri],
    );
    const wanted = async () => {
      const told = heard.findLast((one) => one.what === 'message') as {
        push: { preferenceId: string }[];
      };
      return push.groupWanted(userId, {
        chatId: home.chatId,
        messageId,
        preferenceId: told.push[0].preferenceId,
      });
    };
    await home.tell(
      [{ member: bob.uri, now: home.standing({ unreadCount: 1 }) }],
      { what: 'message', messageId, sender: home.server.actorId },
    );
    await until(async () => (await bob.unread()).groups === 1);
    expect(await wanted()).toBe(true);

    const answer = (now: object) => () => ({
      status: 200,
      body: {
        at: new Date().toISOString(),
        now: home.standing({ unreadCount: 1, ...now }),
      },
    });
    home.answer('PUT', '/notifications', answer({ muted: true }));
    await bob.put(`${path}/notifications`, { muted: true }).expect(204);
    expect(await bob.chats()).toMatchObject([{ muted: true, unreadCount: 1 }]);
    expect(await bob.unread()).toEqual({ messages: 0, requests: 0 });
    expect(await wanted()).toBe(false);
    // Unmuted since: what waited in the queue from before stays unsent.
    home.answer('PUT', '/notifications', answer({ muted: false }));
    await bob.put(`${path}/notifications`, { muted: false }).expect(204);
    expect(await wanted()).toBe(false);

    heard.splice(0);
    home.answer('POST', '/read', answer({ unreadCount: 0 }));
    await bob.post(`${path}/read`, { upTo: messageId }).expect(204);
    expect(await bob.unread()).toEqual({ messages: 0, requests: 0 });
    expect(heard).toMatchObject([{ what: 'read', upTo: messageId }]);
  });

  describe('files', () => {
    const encrypted = () => encryptFile(generateFileKey(), randomBytes(5000));
    const attach = (bob: Someone, path: string, bytes: Uint8Array) =>
      t
        .http()
        .post(`${GROUPS}${path}/attachments`)
        .set(bob.auth)
        .attach('file', Buffer.from(bytes), 'file');

    it('hands an upload to the group’s server, to its owner alone', async () => {
      const { bob, home, path } = await joined();
      const bytes = await encrypted();
      const there = randomUUID();
      const statuses: number[] = [];
      let fetched: Buffer | undefined;
      home.answer('POST', '/attachments', async (body) => {
        const { id, size } = body as { id: string; size: number };
        expect(size).toBe(bytes.length);
        const { server: remote } = home;
        const file = `/e2ee/files/${id}`;
        const other = await signedGet(t, remote, file, remote.neighbourKeyId);
        const owner = await signedGet(t, remote, file);
        statuses.push(other.status, owner.status);
        fetched = owner.body as Buffer;
        return { status: 201, body: { id: there, ref: there, size } };
      });
      const { body } = await attach(bob, path, bytes).expect(201);
      expect(body).toEqual({ id: there, ref: there, size: bytes.length });
      expect(statuses).toEqual([404, 200]);
      expect(fetched?.equals(Buffer.from(bytes))).toBe(true);

      // Their own copy is handed back without fetching it again.
      home.serve(`/attachments/${there}`, { size: bytes.length });
      const { body: link } = await bob
        .get(`${path}/attachments/${there}`)
        .expect(200);
      expect(link.size).toBe(bytes.length);
      const download = await t.http().get(new URL(link.url).pathname);
      expect(Buffer.from(download.body).equals(Buffer.from(bytes))).toBe(true);
    });

    it('keeps no upload the group’s server didn’t take', async () => {
      const { bob, home, path } = await joined();
      home.answer('POST', '/attachments', () => refusal(500, 'INTERNAL'));
      await attach(bob, path, await encrypted()).expect(502);
      home.answer('POST', '/attachments', () =>
        refusal(422, 'ATTACHMENT_INVALID'),
      );
      await attach(bob, path, await encrypted()).expect(422);
      await attach(bob, path, randomBytes(5000)).expect(422);
      const left = await db().query(
        'SELECT 1 FROM remote_group_files WHERE owner_id = $1',
        [await actorId(home.server.actorId)],
      );
      expect(left).toEqual([]);
    });

    it('fetches a file once, asks each time, and lets it go after a day', async () => {
      const { bob, home, path } = await joined();
      const bytes = await encrypted();
      const id = randomUUID();
      home.serve(`/attachments/${id}`, { size: bytes.length });
      home.server.serveBytes(home.path(`/attachments/${id}/content`), bytes);
      const link = async () =>
        (await bob.get(`${path}/attachments/${id}`).expect(200)).body
          .url as string;
      const first = await link();
      const download = await t.http().get(new URL(first).pathname);
      expect(Buffer.from(download.body).equals(Buffer.from(bytes))).toBe(true);
      expect(await link()).toBe(first);
      const fetches = () =>
        home.server.gets.filter((one) => one.path.endsWith('/content')).length;
      expect(fetches()).toBe(1);

      home.serve(`/attachments/${id}`, () =>
        refusal(404, 'ATTACHMENT_NOT_FOUND'),
      );
      const gone = await bob.get(`${path}/attachments/${id}`).expect(404);
      expect(gone.body.errorCode).toBe('ATTACHMENT_NOT_FOUND');

      home.serve(`/attachments/${id}`, { size: bytes.length });
      const cleanup = t.app.get(GroupMessagesCleanup);
      await cleanup.run();
      expect(await link()).toBe(first);
      await db().query(
        `UPDATE remote_group_files SET used_at = now() - interval '25 hours' WHERE id = $1`,
        [id],
      );
      await cleanup.run();
      expect((await t.http().get(new URL(first).pathname)).status).toBe(404);
      await link();
      expect(fetches()).toBe(2);
    });

    it('fetches a file again when its cleanup got no further than the bytes', async () => {
      const { bob, home, path } = await joined();
      const bytes = await encrypted();
      const id = randomUUID();
      home.serve(`/attachments/${id}`, { size: bytes.length });
      home.server.serveBytes(home.path(`/attachments/${id}/content`), bytes);
      const download = async () => {
        const { body } = await bob.get(`${path}/attachments/${id}`).expect(200);
        return t.http().get(new URL(body.url as string).pathname);
      };
      expect((await download()).status).toBe(200);
      const [kept] = await db().query<{ storage_key: string }[]>(
        'SELECT storage_key FROM remote_group_files WHERE id = $1',
        [id],
      );
      await db().query(
        `UPDATE remote_group_files SET used_at = now() - interval '25 hours' WHERE id = $1`,
        [id],
      );
      await t.app.get(OpaqueFiles).delete([kept.storage_key]);
      const again = await download();
      expect(again.status).toBe(200);
      expect(Buffer.from(again.body).equals(Buffer.from(bytes))).toBe(true);
    });

    it('takes no file of another size, or that is no encrypted one', async () => {
      const { bob, home, path } = await joined();
      const id = randomUUID();
      home.serve(`/attachments/${id}`, { size: 5000 });
      home.server.serveBytes(
        home.path(`/attachments/${id}/content`),
        randomBytes(5000),
      );
      await bob.get(`${path}/attachments/${id}`).expect(502);
    });
  });

  it('tells who blocked its owner of nothing about an invitation that waits', async () => {
    const [bob, home] = await Promise.all([
      someone(),
      server().then((remote) => new RemoteGroupHome(t, remote)),
    ]);
    const dana = await someone();
    await home.invite(bob.uri);
    await until(async () => (await bob.chats()).length === 1);
    await t
      .http()
      .put(`/api/v1/blocks/${remoteHandle(home.server)}`)
      .set(bob.auth)
      .expect((res) => expect(res.status).toBeLessThan(300));
    heard.splice(0);
    // Someone joined there, then the invitation was taken back. One at a
    // time: this server asks for the invitation again after the first, and an
    // answer given after the second would say that it still waits.
    const changed = { ...home.invited(), roster: 9 };
    home.serveChat(changed);
    await home.tell([{ member: bob.uri, now: changed }]);
    await until(
      async () =>
        (
          await db().query(
            `SELECT 1 FROM remote_group_chats
              WHERE chat_id = $1 AND (standing->>'roster')::int = 9`,
            [home.chatId],
          )
        ).length === 1,
    );
    await home.tell([{ member: bob.uri, now: null }]);
    // One after them that is told, so both were handled.
    await new RemoteGroupHome(t, home.server).invite(dana.uri);
    await until(async () => (await dana.chats()).length === 1);
    await until(
      async () =>
        (
          await db().query(
            'SELECT 1 FROM remote_group_chats WHERE chat_id = $1',
            [home.chatId],
          )
        ).length === 0,
    );
    expect(heard.flatMap((notice) => notice.actorIds)).toEqual([
      await actorId(dana.uri),
    ]);
  });

  it('takes nobody out by declining once they have joined, also while that server is silent', async () => {
    const { bob, home, path } = await joined();
    home.answer('POST', '/departures', () => refusal(503, 'DOWN'));
    const answer = await bob.post(`${path}/departures`, {
      memberId: null,
      proof: null,
    });
    expect([answer.status, answer.body.errorCode]).toEqual([
      409,
      'GROUP_CHAT_STALE',
    ]);
    expect(await bob.chats()).toMatchObject([{ state: 'member' }]);
    expect(home.asked).toHaveLength(0);
  });

  it('leaves at once, and tells a silent server later', async () => {
    const { bob, home, path } = await joined();
    const proof = {
      v: 1,
      groupId: home.groupId,
      by: bob.uri,
      byKeyVersion: 1,
      member: bob.uri,
      memberKeyVersion: 1,
      createdAt: new Date().toISOString(),
      signature: randomBytes(3373).toString('base64url'),
    };
    // Nobody else's to remove.
    await bob
      .post(`${path}/departures`, {
        memberId: await actorId(home.server.actorId),
        proof,
      })
      .expect(403);
    home.answer('POST', '/departures', () =>
      home.asked.length < 2 ? refusal(503, 'DOWN') : { status: 204 },
    );
    await bob.post(`${path}/departures`, { memberId: null, proof }).expect(204);
    expect(await bob.chats()).toHaveLength(0);
    await until(async () => home.asked.length === 2);
    expect(home.asked[1]).toMatchObject({
      body: { proof },
      signedBy: `${bob.uri}#main-key`,
    });
    // That server had not heard yet when it told of something else.
    await home.tell([{ member: bob.uri, now: home.standing() }]);
    const other = new RemoteGroupHome(t, home.server);
    await other.invite(bob.uri);
    await until(async () => (await bob.chats()).length > 0);
    expect(await bob.chats()).toMatchObject([{ id: other.chatId }]);
  });

  it('says no more that someone left once they are invited again', async () => {
    const { bob, home, path } = await joined();
    const proof = {
      v: 1,
      groupId: home.groupId,
      by: bob.uri,
      byKeyVersion: 1,
      member: bob.uri,
      memberKeyVersion: 1,
      createdAt: new Date().toISOString(),
      signature: randomBytes(3373).toString('base64url'),
    };
    const waiting = async () =>
      (
        await db().query<unknown[]>(
          `SELECT 1 FROM nest_outbox.messages
            WHERE topic = 'group_chat.left' AND payload::text LIKE $1`,
          [`%${home.chatId}%`],
        )
      ).length;
    home.answer('POST', '/departures', () => refusal(503, 'DOWN'));
    await bob.post(`${path}/departures`, { memberId: null, proof }).expect(204);
    expect(await waiting()).toBe(1);
    // The owner saw them still in it, took them out and invited them anew.
    await home.invite(bob.uri);
    await until(async () => (await bob.chats()).length === 1);
    await until(async () => (await waiting()) === 0);
    expect(await bob.chats()).toMatchObject([
      { id: home.chatId, state: 'invited' },
    ]);
  });

  describe('an invitation declined while its server is silent', () => {
    async function declined() {
      const bob = await someone();
      const home = new RemoteGroupHome(t, await server());
      await home.invite(bob.uri);
      await until(async () => (await bob.chats()).length === 1);
      const first = home.chat(home.invited());
      home.serve('', () => ({
        at: new Date().toISOString(),
        chat: first,
        members: [],
      }));
      await home.tell([{ member: bob.uri, now: home.invited() }]);
      const signature = async () =>
        (
          await db().query<{ signature: string }[]>(
            `SELECT invite->'invite'->>'signature' AS signature
               FROM remote_group_chats WHERE chat_id = $1`,
            [home.chatId],
          )
        )[0]?.signature;
      await until(
        async () => (await signature()) === first.invite!.invite.signature,
      );
      let up = false;
      home.answer('POST', '/departures', () =>
        up ? { status: 204 } : refusal(503, 'DOWN'),
      );
      await bob
        .post(`/${home.chatId}/departures`, { memberId: null, proof: null })
        .expect(204);
      const waiting = async () =>
        (
          await db().query<unknown[]>(
            `SELECT 1 FROM nest_outbox.messages
              WHERE topic = 'group_chat.left' AND payload::text LIKE $1`,
            [`%${home.chatId}%`],
          )
        ).length;
      expect(await waiting()).toBe(1);
      const answers = () => (up = true);
      return { bob, home, waiting, answers };
    }

    it('is left alone once there is another one', async () => {
      const { bob, home, waiting, answers } = await declined();
      await home.invite(bob.uri);
      await until(async () => (await bob.chats()).length === 1);
      const asked = home.asked.length;
      answers();
      await until(async () => (await waiting()) === 0);
      expect(home.asked).toHaveLength(asked);
      expect(await bob.chats()).toMatchObject([{ state: 'invited' }]);
    });

    it('is still declined when that server speaks of it again', async () => {
      const { bob, home, waiting, answers } = await declined();
      await home.tell([{ member: bob.uri, now: home.invited() }], {
        what: 'invited',
        sender: home.server.actorId,
      });
      await until(async () => (await bob.chats()).length === 1);
      const asked = home.asked.length;
      answers();
      await until(async () => (await waiting()) === 0);
      expect(home.asked.length).toBeGreaterThan(asked);
    });
  });

  it('is out of every group with new keys, and says so to their servers', async () => {
    const { bob, home } = await joined();
    home.server.answer('PUT', '/group-chats-api/record', () => ({
      status: 204,
    }));
    await bob.device.reset();
    await until(async () => (await bob.chats()).length === 0);
    await until(async () => home.asked.length === 1);
    expect(home.asked[0]).toMatchObject({
      path: '/group-chats-api/record',
      body: accountRecordToJson(bob.device.record),
      signedBy: `${bob.uri}#main-key`,
    });
    expect(bob.device.record.keyVersion).toBe(2);
  });

  it('hides the groups of a blocked server, and asks it nothing', async () => {
    const { bob, home, path } = await joined();
    const blocks = t.app.get(FederationBlocks);
    const [admin] = (await db().query(
      'SELECT id, actor_id AS "actorId" FROM users LIMIT 1',
    )) as User[];
    // Every server of these tests: taken back at once.
    const invited = new RemoteGroupHome(t, home.server);
    await invited.invite(bob.uri);
    await home.tell([
      { member: bob.uri, now: home.standing({ unreadCount: 3 }) },
    ]);
    await until(async () => (await bob.unread()).groups === 3);
    await until(async () => (await bob.unread()).invitations === 1);
    await blocks.block(admin, '127.0.0.1');
    try {
      expect(await bob.chats()).toHaveLength(0);
      // Nor do they count: nobody could open them to read.
      expect(await bob.unread()).toEqual({ messages: 0, requests: 0 });
      const asked = home.server.gets.length;
      await bob.get(`${path}/messages`).expect(404);
      expect(home.server.gets).toHaveLength(asked);
    } finally {
      await blocks.unblock(admin, '127.0.0.1');
    }
    expect(await bob.chats()).toHaveLength(2);
    expect(await bob.unread()).toMatchObject({ groups: 3, invitations: 1 });
  });

  it('shows the list as it stands, and reads it again behind it', async () => {
    const { bob, home } = await joined();
    const missed = new RemoteGroupHome(t, home.server);
    missed.serveChat(missed.invited());
    let listed: object[] = [
      home.chat(home.standing({ unreadCount: 4 })),
      missed.chat(missed.invited()),
      // Left while that server was silent, say: not theirs any more.
      new RemoteGroupHome(t, home.server).chat(home.standing()),
    ];
    home.server.serveWith('/group-chats-api/chats', () => ({
      at: new Date().toISOString(),
      items: listed,
    }));
    const again = () =>
      db().query(
        `UPDATE remote_group_chats SET asked_at = now() - interval '2 minutes'`,
      );
    await again();
    expect(await bob.chats()).toMatchObject([{ unreadCount: 0 }]);
    await until(async () => (await bob.chats()).length === 2);
    expect((await bob.unread()).groups).toBe(4);
    const lists = () =>
      home.server.gets.filter((one) => one.path === '/group-chats-api/chats')
        .length;
    // Not asked again within a minute.
    expect(lists()).toBe(1);

    listed = [missed.chat(missed.invited())];
    await again();
    await bob.chats();
    await until(async () => (await bob.chats()).length === 1);
    expect(lists()).toBe(2);
  });

  it('doesn’t bring back what was declined while the list was on its way', async () => {
    const { bob, home } = await joined();
    const other = new RemoteGroupHome(t, home.server);
    await other.invite(bob.uri);
    await until(async () => (await bob.chats()).length === 2);
    const items = [
      home.chat(home.standing({ unreadCount: 4 })),
      other.chat(other.invited()),
    ];
    home.server.serveWith('/group-chats-api/chats', async () => {
      const at = new Date().toISOString();
      await bob
        .post(`/${other.chatId}/departures`, { memberId: null, proof: null })
        .expect(204);
      return { at, items };
    });
    await db().query(
      `UPDATE remote_group_chats SET asked_at = now() - interval '2 minutes'`,
    );
    await t.app.get(RemoteGroupChats).refresh(await actorId(bob.uri));
    expect(await bob.chats()).toMatchObject([
      { id: home.chatId, unreadCount: 4 },
    ]);
  });

  it('reads the list again also when many invitations with pictures wait', async () => {
    const { bob, home } = await joined();
    const waiting = Array.from({ length: 12 }, () => {
      const { invite, ...chat } = new RemoteGroupHome(t, home.server).chat(
        home.invited(),
      );
      // The most a name with a picture takes.
      const profile = 'A'.repeat(111_000);
      return { ...chat, invite: { ...invite!, profile } };
    });
    home.server.serveWith('/group-chats-api/chats', () => ({
      at: new Date().toISOString(),
      items: [home.chat(home.standing({ unreadCount: 4 })), ...waiting],
    }));
    await db().query(
      `UPDATE remote_group_chats SET asked_at = now() - interval '2 minutes'`,
    );
    await bob.chats();
    await until(async () => (await bob.unread()).groups === 4);
    await until(async () => (await bob.chats()).length === 13);
  });

  it('keeps the name of the invitation until a chat key has it', async () => {
    const { bob, home } = await joined();
    const { invite } = home.chat(home.invited());
    const keyId = randomUUID();
    const invitation = async () =>
      (await bob.get().expect(200)).body.items[0].invite as object | null;
    home.serve('', () => ({
      at: new Date().toISOString(),
      chat: { ...home.chat(home.standing()), invite },
      members: [],
    }));
    await bob.get(`/${home.chatId}`).expect(200);
    expect(await invitation()).toMatchObject({ profile: invite!.profile });
    // What is told of a member says nothing of it.
    await home.tell([
      { member: bob.uri, now: home.standing({ memberCount: 3 }) },
    ]);
    await until(async () => heard.length > 0);
    expect(await invitation()).toMatchObject({ profile: invite!.profile });
    heard.splice(0);
    await home.tell([
      {
        member: bob.uri,
        now: home.standing({ profile: { keyId, number: 1 } }),
      },
    ]);
    await until(async () => heard.length > 0);
    expect(await invitation()).toBeNull();
  });

  it('has the person’s own marks, and answers for people here itself', async () => {
    const { bob, home, path } = await joined();
    const carol = await someone();
    const pletyvo = new RemotePletyvo(home.server);
    const forged = {
      ...accountRecordToJson(carol.device.record),
      signingKey: randomBytes(1984).toString('base64url'),
    };
    home.answer('POST', '/records', () => ({
      status: 200,
      body: {
        items: [
          { record: accountRecordToJson(pletyvo.record), marks: [] },
          { record: forged, marks: [] },
        ],
      },
    }));
    const of = [
      { actor: home.server.actorId, keyVersion: 1 },
      { actor: carol.uri, keyVersion: 1 },
    ];
    const mark = randomBytes(32).toString('base64url');
    // Someone who can't be read here, on a silent or blocked server: the
    // others' marks are kept all the same.
    const unknown = { actor: 'https://nobody.example/users/x', keyVersion: 1 };
    await bob
      .put(`${path}/trust`, {
        items: [unknown, ...of].map((one) => ({ ...one, mark })),
      })
      .expect(204);
    const { body } = await bob.post(`${path}/records`, { of }).expect(200);
    expect(body.items).toEqual([
      {
        record: accountRecordToJson(pletyvo.record),
        marks: [{ keyVersion: 1, mark }],
      },
      {
        record: accountRecordToJson(carol.device.record),
        marks: [{ keyVersion: 1, mark }],
      },
    ]);
  });

  it('keeps the encrypted name, so it shows while that server is silent', async () => {
    const { bob, home, path } = await joined();
    const keyId = randomUUID();
    const profile = {
      number: 1,
      ciphertext: randomBytes(600).toString('base64url'),
      key: {
        envelope: {
          v: 1,
          groupId: home.groupId,
          keyId,
          creator: home.server.actorId,
          creatorKeyVersion: 1,
          createdAt: new Date().toISOString(),
          roster: 2,
          members: [
            {
              member: bob.uri,
              keyVersion: 1,
              wrap: randomBytes(32).toString('base64url'),
            },
          ],
          signature: randomBytes(3373).toString('base64url'),
        },
        wrap: {
          kem: randomBytes(KEM_CIPHERTEXT_BYTES).toString('base64url'),
          wrapped: randomBytes(WRAPPED_KEY_BYTES).toString('base64url'),
        },
      },
      records: [],
    };
    home.serve('/profile', profile);
    await home.tell([
      {
        member: bob.uri,
        now: home.standing({ profile: { keyId, number: 1 } }),
      },
    ]);
    await until(async () => heard.length > 0);
    expect((await bob.get(`${path}/profile`).expect(200)).body).toEqual(
      profile,
    );
    home.serve('/profile', () => refusal(503, 'DOWN'));
    expect((await bob.get(`${path}/profile`).expect(200)).body).toEqual(
      profile,
    );
    // Another name since: that one has to be asked for.
    await home.tell([
      {
        member: bob.uri,
        now: home.standing({
          profileNumber: 2,
          profile: { keyId, number: 2 },
        }),
      },
    ]);
    await until(
      async () =>
        (await bob.get().expect(200)).body.items[0].profileNumber === 2,
    );
    await bob.get(`${path}/profile`).expect(502);
  });
});
