import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import type { OutboxHandlerContext } from '@nestjs/outbox';
import {
  type AccountRecord,
  accountRecordFromJson,
  createChatKey,
  decryptFile,
  envelopeToJson,
  equalBytes,
  fromBase64Url,
  toBase64Url,
  verifyAccountRecord,
} from '@pletyvo/e2ee';
import type { Queue } from 'bullmq';
import { ActorsService } from '../src/actors/actors.service.js';
import { RefreshCookie } from '../src/auth/refresh-cookie.js';
import type { Env } from '../src/config/env.schema.js';
import {
  ConversationsService,
  type ReceiveResult,
} from '../src/conversations/conversations.service.js';
import { InboxHandlers } from '../src/federation/inbox.handlers.js';
import { MessageFederation } from '../src/federation/message-federation.js';
import { RemoteMessages } from '../src/federation/remote-messages.js';
import { PUSH_QUEUE } from '../src/notifications/push-subscriptions.service.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { Device, type MessageView } from './support/e2ee-device.js';
import { EventReader } from './support/event-reader.js';
import { FakeBrowser, FakePushService, TEST_VAPID } from './support/push.js';
import {
  actorUri,
  befriendRemote,
  deliver,
  remoteActivity,
  remoteHandle,
  signedGet,
  until,
} from './support/remote-friends.js';
import {
  MESSAGE_MEDIA_TYPE,
  RemotePletyvo,
  type SealedMessage,
} from './support/remote-pletyvo.js';
import { type Received, RemoteServer } from './support/remote-server.js';

let groups = 0;

/**
 * Encrypted messages between this server and another Pletyvo server, the
 * other one played by `RemotePletyvo`.
 */
describe('Encrypted messages between servers (e2e)', () => {
  let t: TestApp;
  let domain: string;
  let base: string;
  /** Where the app listens, for what reads a stream from it. */
  let live: string;
  /** A friend's server, and one of someone nobody here knows. */
  let remote: RemoteServer;
  let elsewhere: RemoteServer;
  let bo: RemotePletyvo;
  let stranger: RemotePletyvo;
  /** Every other server a test started. */
  const servers: RemoteServer[] = [];
  const pushService = new FakePushService();
  const readers: EventReader[] = [];
  let browsers = 0;

  beforeAll(async () => {
    await pushService.start();
    t = await createTestApp({ vapid: TEST_VAPID });
    await t.app.listen(0, '127.0.0.1');
    const { port } = (
      t.app.getHttpServer() as unknown as Server
    ).address() as AddressInfo;
    live = `http://127.0.0.1:${port}`;
    const config: ConfigService<Env, true> = t.app.get(ConfigService);
    domain = config.get('INSTANCE_DOMAIN', { infer: true });
    base = config.get('INSTANCE_URL', { infer: true });
    remote = await server();
    elsewhere = await server();
    bo = new RemotePletyvo(remote);
    stranger = new RemotePletyvo(elsewhere);
  });

  afterAll(async () => {
    await Promise.all(readers.map((reader) => reader.close()));
    await t.app.close();
    await pushService.stop();
    await Promise.all(servers.map((each) => each.stop()));
  });

  /** Another server, stopped when the tests are over. */
  const server = async () => {
    const started = await RemoteServer.start();
    servers.push(started);
    return started;
  };

  const http = () => t.http();
  const name = (of: Device) => of.person.account.username;
  const device = async () => Device.setUp(t, await registerUser(t));
  /** The same request with no signature. */
  const unsigned = (path: string) => http().get(path).set('Host', domain);
  /** As another person of the friend's server, who has no part in anything. */
  const asNeighbour = (path: string) =>
    signedGet(t, remote, path, remote.neighbourKeyId);
  const block = (by: Device, who: RemotePletyvo) =>
    http()
      .put(`/api/v1/blocks/${who.person.handle}`)
      .set(by.person.auth)
      .expect(204);
  /** Someone on another server as the app has them stored. */
  const stored = async (who: RemotePletyvo) => {
    const actor = await t.app.get(ActorsService).findRemote(who.person.id);
    if (!actor) throw new Error('Nobody here has heard of them');
    return actor;
  };
  /** A new person here, a friend of someone there, and their conversation. */
  const friendOf = async (who: RemotePletyvo) => {
    const alice = await device();
    await befriendRemote(t, alice.person, who.server);
    const { id } = await alice.open(who.person.handle);
    return { alice, id };
  };
  const friendOfBo = () => friendOf(bo);
  /** The person's record as another server gets it, verified. */
  const recordOf = async (of: Device, as = bo): Promise<AccountRecord> => {
    const res = await as.get(t, `/e2ee/keys/${name(of)}`);
    expect(res.status).toBe(200);
    const record = accountRecordFromJson(res.body);
    expect(verifyAccountRecord(record)).toBe(true);
    return record;
  };
  /** What a message of the person says to who it is for, who asks for its key. */
  const readBy = async (
    reader: RemotePletyvo,
    from: Device,
    message: Pick<MessageView, 'keyId' | 'clientId' | 'ciphertext'>,
  ) => {
    const key = await reader.get(t, `/e2ee/chat-keys/${message.keyId}`);
    expect(key.status).toBe(200);
    const chatKey = await reader.openKey(
      key.body,
      await recordOf(from, reader),
    );
    return reader.read(chatKey, {
      keyId: message.keyId,
      clientId: message.clientId,
      ciphertext: message.ciphertext!,
      sender: from.actor,
    });
  };
  const readByBo = (from: Device, message: MessageView) =>
    readBy(bo, from, message);
  /** A person on another Pletyvo server nobody here has asked anything of. */
  const someoneNew = async () => new RemotePletyvo(await server());
  /** What the app asked that server's `/e2ee/*` addresses, in order. */
  const asks = (of: RemoteServer) =>
    of.gets.filter((get) => get.path.startsWith('/e2ee/'));
  /** The key the app signs with for a person here. */
  const keyOf = (of: Device) => `${of.actor}#main-key`;
  const uriOf = (message: MessageView) => `${base}/e2ee/messages/${message.id}`;
  /** The activity with that id, once an inbox of the server got it. */
  const arrival = async (at: RemoteServer, id: string) => {
    await at.waitFor((activity) => activity.id === id);
    return at.posts.find((post) => post.activity.id === id)!;
  };
  /** The person and someone there are friends no more. */
  const unfriend = (who: Device, with_: RemotePletyvo) =>
    http()
      .delete(`/api/v1/friends/${encodeURIComponent(with_.person.handle)}`)
      .set(who.person.auth)
      .expect(204);
  /** Other servers see nothing of the person from here on, but their friends there. */
  const hide = (who: Device) =>
    http()
      .patch('/api/v1/profiles/me/settings')
      .set(who.person.auth)
      .send({ profileVisibility: 'signed_in' })
      .expect(200);

  describe('what this server answers another', () => {
    it('a person`s key record, to a signed request of someone they have not blocked', async () => {
      const alice = await device();
      const path = `/e2ee/keys/${name(alice)}`;

      const res = await bo.get(t, path);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('private');
      expect(res.body).toEqual({
        v: 1,
        actor: alice.actor,
        keyVersion: 1,
        signingKey: expect.any(String),
        encryptionKey: expect.any(String),
        signature: expect.any(String),
      });
      expect(verifyAccountRecord(accountRecordFromJson(res.body))).toBe(true);
      // Anyone signed may ask: this is how a stranger starts a request.
      expect((await asNeighbour(path)).status).toBe(200);

      const refused = await unsigned(path).expect(401);
      expect(refused.body.errorCode).toBe('SIGNATURE_REQUIRED');
      expect(refused.headers['cache-control']).toBe('private');

      await block(alice, bo);
      const blocked = await bo.get(t, path);
      expect(blocked.status).toBe(404);
      expect(blocked.headers['cache-control']).toBe('private');
      expect((await asNeighbour(path)).status).toBe(200);
    });

    it('no key record of a hidden person, a group, someone without messages, or nobody', async () => {
      const hidden = await device();
      await http()
        .patch('/api/v1/profiles/me/settings')
        .set(hidden.person.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);
      const without = await registerUser(t);
      groups += 1;
      const slug = `fm_group_${process.pid}_${groups}`.slice(0, 30);
      await http()
        .post('/api/v1/groups')
        .set(without.auth)
        .send({ slug, name: 'A group', description: 'Not a person.' })
        .expect(201);

      for (const who of [
        name(hidden),
        without.account.username,
        slug,
        'nobody_here',
      ])
        expect((await bo.get(t, `/e2ee/keys/${who}`)).status).toBe(404);
      expect((await bo.get(t, '/e2ee/keys/Not%20A%20Name')).status).toBe(400);
    });

    it('what a person who hid their profile sent, to their friend alone', async () => {
      const { alice, id } = await friendOfBo();
      await hide(alice);
      await alice.send(id, 'для друга');
      const path = `/e2ee/outbox/${name(alice)}?limit=100`;
      const page = await bo.get(t, path);
      expect(page.status).toBe(200);
      expect(page.body.items).toHaveLength(1);

      // Friends no more: nothing more of theirs, what wasn't sent neither.
      await unfriend(alice, bo);
      expect((await bo.get(t, path)).status).toBe(404);
    });

    it('an older key version only to who has a chat key made under it', async () => {
      const { alice, id } = await friendOfBo();
      await alice.send(id, 'під першими ключами');
      await alice.reset();
      const path = `/e2ee/keys/${name(alice)}`;

      expect((await bo.get(t, path)).body.keyVersion).toBe(2);
      const old = await bo.get(t, `${path}?version=1`);
      expect(old.status).toBe(200);
      expect(old.body.keyVersion).toBe(1);
      expect(verifyAccountRecord(accountRecordFromJson(old.body))).toBe(true);
      // The current one by its number is as without a number.
      expect((await bo.get(t, `${path}?version=2`)).body.keyVersion).toBe(2);

      expect((await asNeighbour(`${path}?version=1`)).status).toBe(404);
      expect((await asNeighbour(`${path}?version=2`)).status).toBe(200);
      expect((await bo.get(t, `${path}?version=3`)).status).toBe(404);
      expect((await bo.get(t, `${path}?version=0`)).status).toBe(400);
      expect((await unsigned(`${path}?version=1`)).status).toBe(401);
    });

    it('a chat key, to the other person of its conversation alone', async () => {
      const { alice, id } = await friendOfBo();
      const sent = await alice.send(id, 'ключ для Бо');
      const path = `/e2ee/chat-keys/${sent.keyId}`;

      const res = await bo.get(t, path);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('private');
      expect(res.body).toMatchObject({
        v: 1,
        keyId: sent.keyId,
        creator: alice.actor,
        creatorKeyVersion: 1,
      });
      // It opens with Bo's keys, and what Alice wrote reads under it.
      expect((await readByBo(alice, sent)).text).toBe('ключ для Бо');

      expect((await asNeighbour(path)).status).toBe(404);
      expect((await stranger.get(t, path)).status).toBe(404);
      expect((await unsigned(path)).status).toBe(401);
      expect((await bo.get(t, `/e2ee/chat-keys/${randomUUID()}`)).status).toBe(
        404,
      );
      expect((await bo.get(t, '/e2ee/chat-keys/not-an-id')).status).toBe(400);

      await block(alice, bo);
      expect((await bo.get(t, path)).status).toBe(404);
    });

    it('what a person sent the asker: oldest first, in pages, deleted ones empty', async () => {
      const { alice, id } = await friendOfBo();
      const first = await alice.send(id, 'перше');
      const second = await alice.send(id, 'друге');
      const third = await alice.send(id, 'третє');
      // What Bo wrote is not Alice's to hand out.
      const boActor = await stored(bo);
      const self = (await t.app.get(ActorsService).findLocal(name(alice)))!;
      const received = await t.app.get(ConversationsService).receive({
        recipient: self,
        sender: boActor,
        uri: `${remote.origin}/e2ee/messages/${randomUUID()}`,
        clientId: randomUUID(),
        keyId: first.keyId,
        ciphertext: Buffer.from(fromBase64Url(first.ciphertext!)),
        attachments: [],
      });
      expect(received.outcome).toBe('stored');
      const path = `/e2ee/outbox/${name(alice)}`;

      const all = await bo.get(t, path);
      expect(all.status).toBe(200);
      expect(all.headers['cache-control']).toBe('private');
      expect(all.body).toEqual({
        v: 1,
        accepted: true,
        items: [first, second, third].map((message) => ({
          cursor: expect.any(String),
          uri: expect.stringMatching(
            new RegExp(`/e2ee/messages/${message.id}$`),
          ),
          clientId: message.clientId,
          keyId: message.keyId,
          ciphertext: message.ciphertext,
          attachments: [],
          deleted: false,
        })),
        next: null,
      });

      const two = await bo.get(t, `${path}?limit=2`);
      expect(two.body.items.map((item: MessageView) => item.clientId)).toEqual([
        first.clientId,
        second.clientId,
      ]);
      expect(two.body.next).toEqual(expect.any(String));
      const rest = await bo.get(
        t,
        `${path}?limit=2&after=${encodeURIComponent(two.body.next)}`,
      );
      expect(rest.body).toMatchObject({
        items: [{ clientId: third.clientId }],
        next: null,
      });

      await http()
        .delete(`/api/v1/conversations/${id}/messages/${second.id}`)
        .set(alice.person.auth)
        .expect(204);
      const after = await bo.get(t, path);
      expect(after.body.items).toMatchObject([
        { clientId: first.clientId, deleted: false },
        {
          clientId: second.clientId,
          uri: expect.stringMatching(new RegExp(`/${second.id}$`)),
          ciphertext: null,
          deleted: true,
        },
        { clientId: third.clientId, deleted: false },
      ]);

      expect((await bo.get(t, `${path}?limit=0`)).status).toBe(400);
      expect((await bo.get(t, `${path}?limit=101`)).status).toBe(400);
      expect((await unsigned(path)).status).toBe(401);
    });

    it('the outbox names the retention a message set, and the chat’s once chosen', async () => {
      const { alice, id } = await friendOfBo();
      const plain = await alice.send(id, 'перше');
      const before = await bo.get(t, `/e2ee/outbox/${name(alice)}`);
      expect(before.body).not.toHaveProperty('chatRetention');
      const change = await http()
        .post(`/api/v1/conversations/${id}/messages`)
        .set(alice.person.auth)
        .send({ ...(await alice.seal(id, 'notice')), retention: '7d' })
        .expect(201);
      const page = await bo.get(t, `/e2ee/outbox/${name(alice)}`);
      expect(page.status).toBe(200);
      const items = page.body.items as Record<string, unknown>[];
      expect(items.map((item) => item.clientId)).toEqual([
        plain.clientId,
        change.body.clientId,
      ]);
      expect(items[0]).not.toHaveProperty('retention');
      expect(items[1]).toMatchObject({ retention: '7d' });
      expect(page.body.chatRetention).toEqual({
        value: '7d',
        chosenAt: expect.any(String),
      });
    });

    it('the outbox says whether the conversation is accepted, and is for its other person alone', async () => {
      const { alice, id } = await friendOfBo();
      await alice.send(id, 'для Бо');
      const asked = await alice.open(stranger.person.handle);
      const request = await alice.send(asked.id, 'можна?');
      const path = `/e2ee/outbox/${name(alice)}`;

      const waiting = await stranger.get(t, path);
      expect(waiting.status).toBe(200);
      expect(waiting.body).toMatchObject({
        accepted: false,
        items: [{ clientId: request.clientId }],
        next: null,
      });
      expect((await bo.get(t, path)).body).toMatchObject({
        accepted: true,
        items: [{ deleted: false }],
      });

      // Nobody else has a conversation with her; nor Bo with someone else.
      expect((await asNeighbour(path)).status).toBe(404);
      const carol = await device();
      expect((await bo.get(t, `/e2ee/outbox/${name(carol)}`)).status).toBe(404);
      expect((await bo.get(t, '/e2ee/outbox/nobody_here')).status).toBe(404);

      await block(alice, bo);
      expect((await bo.get(t, path)).status).toBe(404);
      expect((await stranger.get(t, path)).status).toBe(200);
    });

    it('a file of a message, to the other person of its conversation, until the message is deleted', async () => {
      const { alice, id } = await friendOfBo();
      const plain = new TextEncoder().encode('план на суботу'.repeat(500));
      const sent = await alice.sendFile(id, 'ось файл', {
        name: 'план.txt',
        type: 'text/plain',
        bytes: plain,
      });
      const [file] = sent.attachments;
      const path = `/e2ee/files/${file.id}`;
      // An upload no message took is nobody's to fetch.
      const unclaimed = await alice.upload(id, {
        name: 'чернетка.txt',
        type: 'text/plain',
        bytes: plain,
      });

      const listed = await bo.get(t, `/e2ee/outbox/${name(alice)}`);
      expect(listed.body.items[0].attachments).toEqual([
        { id: file.id, size: file.size },
      ]);

      const res = await bo.get(t, path);
      expect(res.status).toBe(200);
      expect(Buffer.isBuffer(res.body)).toBe(true);
      expect(res.headers).toMatchObject({
        'content-type': 'application/octet-stream',
        'cache-control': 'private',
        'x-content-type-options': 'nosniff',
      });
      expect((res.body as Buffer).length).toBe(file.size);
      // The key and the name came inside the message, which only Bo opens.
      const payload = await readByBo(alice, sent);
      const [ref] = payload.attachments ?? [];
      expect(ref).toMatchObject({ id: file.ref, name: 'план.txt' });
      expect(
        Buffer.from(
          await decryptFile(fromBase64Url(ref.key), res.body as Buffer),
        ).equals(Buffer.from(plain)),
      ).toBe(true);

      expect((await asNeighbour(path)).status).toBe(404);
      expect((await stranger.get(t, path)).status).toBe(404);
      expect((await unsigned(path)).status).toBe(401);
      expect((await bo.get(t, `/e2ee/files/${unclaimed.id}`)).status).toBe(404);
      expect((await bo.get(t, `/e2ee/files/${randomUUID()}`)).status).toBe(404);

      await http()
        .delete(`/api/v1/conversations/${id}/messages/${sent.id}`)
        .set(alice.person.auth)
        .expect(204);
      expect((await bo.get(t, path)).status).toBe(404);
    });

    it('no file to who the sender blocked', async () => {
      const { alice, id } = await friendOfBo();
      const sent = await alice.sendFile(id, 'ось файл', {
        name: 'a.txt',
        type: 'text/plain',
        bytes: new TextEncoder().encode('вміст'),
      });
      const path = `/e2ee/files/${sent.attachments[0].id}`;
      expect((await bo.get(t, path)).status).toBe(200);

      await block(alice, bo);
      expect((await bo.get(t, path)).status).toBe(404);
    });
  });

  describe('writing to another server', () => {
    /** The ids of what the person's actor sent that server, in order. */
    const sentBy = (from: Device, at: RemoteServer) =>
      at.posts
        .filter((post) => post.activity.actor === from.actor)
        .map((post) => post.activity.id);
    /** An address field, which JSON-LD writes as one value or a list. */
    const all = (value: unknown) => [value ?? []].flat();
    /** What a `Create` carries: its `ChatMessage`, and the content inside. */
    const carried = (create: Received) => {
      const object = create.object as Record<string, unknown>;
      return {
        object,
        content: JSON.parse(object.content as string) as Pick<
          MessageView,
          'keyId' | 'clientId' | 'ciphertext'
        > & { attachments: { id: string; size: number }[] },
      };
    };
    const remove = (by: Device, conversationId: string, message: MessageView) =>
      http()
        .delete(
          `/api/v1/conversations/${conversationId}/messages/${message.id}`,
        )
        .set(by.person.auth)
        .expect(204);
    const keysOf = (as: Device, who: RemotePletyvo | RemoteServer) =>
      http()
        .get(
          `/api/v1/e2ee/keys/${who instanceof RemoteServer ? remoteHandle(who) : who.person.handle}`,
        )
        .set(as.person.auth);
    const openWith = (as: Device, who: RemotePletyvo | RemoteServer) =>
      http()
        .post('/api/v1/conversations')
        .set(as.person.auth)
        .send({
          handle:
            who instanceof RemoteServer ? remoteHandle(who) : who.person.handle,
        });

    it('reads their key record from their server, signed as who asks, and keeps it five minutes', async () => {
      const cy = await someoneNew();
      const alice = await device();
      const carol = await device();

      const { record, standing } = await alice.recordOf(cy.person.handle);
      expect(standing).toBe('first_contact');
      expect(record.actor).toBe(cy.person.id);
      expect(equalBytes(record.signingKey, cy.record.signingKey)).toBe(true);
      const first = { path: '/e2ee/keys/remote', signedBy: keyOf(alice) };
      expect(asks(cy.server)).toEqual([first]);

      // Minutes later, for her and for someone else here: nothing is asked.
      t.clock.advance(4 * 60_000);
      expect((await alice.recordOf(cy.person.handle)).standing).toBe('trusted');
      expect((await carol.recordOf(cy.person.handle)).record.keyVersion).toBe(
        1,
      );
      expect(asks(cy.server)).toEqual([first]);

      t.clock.advance(2 * 60_000);
      await carol.recordOf(cy.person.handle);
      expect(asks(cy.server)).toEqual([
        first,
        { path: '/e2ee/keys/remote', signedBy: keyOf(carol) },
      ]);
    });

    it('goes by the record it has when their server does not answer, and says so when it has none', async () => {
      const cy = await someoneNew();
      const alice = await device();

      cy.keyRecordStatus = 503;
      const none = await keysOf(alice, cy).expect(502);
      expect(none.body.errorCode).toBe('SERVER_UNREACHABLE');

      cy.keyRecordStatus = null;
      await alice.recordOf(cy.person.handle);
      t.clock.advance(6 * 60_000);
      cy.keyRecordStatus = 503;
      const kept = await keysOf(alice, cy).expect(200);
      expect(kept.body.record.keyVersion).toBe(1);
      expect(asks(cy.server)).toHaveLength(3);

      // Their server answers, and has no record for her now: none is told.
      cy.keyRecordStatus = 404;
      const gone = await keysOf(alice, cy).expect(404);
      expect(gone.body.errorCode).toBe('E2EE_NOT_AVAILABLE');
    });

    it('sends a message as a Create of a ChatMessage to their own inbox, for them alone to read', async () => {
      const { alice, id } = await friendOfBo();

      const sent = await alice.send(id, 'Привіт, Бо 👋');
      const post = await arrival(remote, `${uriOf(sent)}#create`);

      expect(post.path).toBe(remote.inboxPath);
      expect(post.signedBy).toBe(keyOf(alice));
      const create = post.activity;
      expect(create).toMatchObject({ type: 'Create', actor: alice.actor });
      const { object, content } = carried(create);
      expect(object).toMatchObject({
        id: uriOf(sent),
        type: 'ChatMessage',
        attributedTo: alice.actor,
        mediaType: MESSAGE_MEDIA_TYPE,
      });
      expect(new Date(object.published as string)).toEqual(
        new Date(sent.createdAt),
      );
      for (const each of [create, object]) {
        expect(all(each.to)).toEqual([bo.person.id]);
        for (const field of ['cc', 'bto', 'bcc', 'audience'])
          expect(each).not.toHaveProperty(field);
      }
      expect(content).toEqual({
        v: 1,
        clientId: sent.clientId,
        keyId: sent.keyId,
        ciphertext: sent.ciphertext,
        attachments: [],
      });
      expect(JSON.stringify(create)).not.toContain('Привіт');
      expect((await readBy(bo, alice, content)).text).toBe('Привіт, Бо 👋');
    });

    it('a message that changes the retention names it to their server', async () => {
      const { alice, id } = await friendOfBo();
      const res = await http()
        .post(`/api/v1/conversations/${id}/messages`)
        .set(alice.person.auth)
        .send({ ...(await alice.seal(id, 'notice')), retention: '30m' })
        .expect(201);
      const post = await arrival(remote, `${uriOf(res.body)}#create`);
      const chatRetention = { value: '30m', chosenAt: expect.any(String) };
      expect(carried(post.activity).content).toMatchObject({
        clientId: res.body.clientId,
        retention: '30m',
        chatRetention,
      });
      // Told again with every message: a change that was missed still counts.
      const next = await alice.send(id, 'далі');
      const later = await arrival(remote, `${uriOf(next)}#create`);
      expect(carried(later.activity).content).toMatchObject({ chatRetention });
      expect(carried(later.activity).content).not.toHaveProperty('retention');
    });

    it('names a message`s files by their ids here and their sizes', async () => {
      const { alice, id } = await friendOfBo();
      const bytes = new TextEncoder().encode('лист.txt, рядок перший');

      const sent = await alice.sendFile(id, 'ось', {
        name: 'лист.txt',
        type: 'text/plain',
        bytes,
      });
      const { content } = carried(
        (await arrival(remote, `${uriOf(sent)}#create`)).activity,
      );

      const [file] = sent.attachments;
      expect(content.attachments).toEqual([{ id: file.id, size: file.size }]);
      // Which is what its server hands the file out by.
      const payload = await readBy(bo, alice, content);
      const fetched = await bo.get(
        t,
        `/e2ee/files/${content.attachments[0].id}`,
      );
      expect(fetched.status).toBe(200);
      expect(
        await decryptFile(
          fromBase64Url(payload.attachments[0].key),
          fetched.body as Buffer,
        ),
      ).toEqual(bytes);
    });

    it('sends the messages of a conversation in the order they were written', async () => {
      const { alice, id } = await friendOfBo();
      const sent: MessageView[] = [];

      for (const text of ['один', 'два', 'три'])
        sent.push(await alice.send(id, text));
      await arrival(remote, `${uriOf(sent[2])}#create`);

      expect(sentBy(alice, remote)).toEqual(
        expect.arrayContaining(sent.map((each) => `${uriOf(each)}#create`)),
      );
      expect(
        sentBy(alice, remote).filter((each) =>
          String(each).endsWith('#create'),
        ),
      ).toEqual(sent.map((each) => `${uriOf(each)}#create`));
    });

    it('sends a request to someone who is no friend', async () => {
      const cy = await someoneNew();
      const alice = await device();
      const { id, state } = await alice.open(cy.person.handle);
      expect(state).toBe('request_sent');

      const sent = await alice.send(id, 'можна вам написати?');
      const post = await arrival(cy.server, `${uriOf(sent)}#create`);

      expect(post.path).toBe(cy.server.inboxPath);
      expect(
        (await readBy(cy, alice, carried(post.activity).content)).text,
      ).toBe('можна вам написати?');
    });

    it('deleting a message sends a Delete that names it', async () => {
      const { alice, id } = await friendOfBo();
      const sent = await alice.send(id, 'не те');
      await arrival(remote, `${uriOf(sent)}#create`);

      await remove(alice, id, sent);
      const post = await arrival(remote, `${uriOf(sent)}#delete`);

      expect(post.path).toBe(remote.inboxPath);
      expect(post.signedBy).toBe(keyOf(alice));
      expect(post.activity).toMatchObject({
        type: 'Delete',
        actor: alice.actor,
        object: uriOf(sent),
      });
      expect(all(post.activity.to)).toEqual([bo.person.id]);
      expect(post.activity).not.toHaveProperty('cc');
    });

    it.each([
      ['', false],
      [', also one she declined before', true],
    ])(
      'accepting a request from another server sends an Accept that names its first message%s',
      async (_, declinedFirst) => {
        const alice = await device();
        // The stranger asked for her keys, so the app has heard of them.
        await recordOf(alice, stranger);
        const uri = `${elsewhere.origin}/e2ee/messages/${randomUUID()}`;
        const got = await t.app.get(ConversationsService).receive({
          recipient: (await t.app.get(ActorsService).findLocal(name(alice)))!,
          sender: await stored(stranger),
          uri,
          clientId: randomUUID(),
          keyId: randomUUID(),
          ciphertext: Buffer.alloc(256 + 28, 1),
          attachments: [],
        });
        if (got.outcome !== 'stored') throw new Error(got.outcome);
        const { id } = got.conversation;
        if (declinedFirst)
          await http()
            .post(`/api/v1/conversations/${id}/decline`)
            .set(alice.person.auth)
            .expect(204);

        await http()
          .post(`/api/v1/conversations/${id}/accept`)
          .set(alice.person.auth)
          .expect(200);
        const post = await arrival(
          elsewhere,
          `${base}/e2ee/conversations/${id}#accept`,
        );

        expect(post.path).toBe(elsewhere.inboxPath);
        expect(post.signedBy).toBe(keyOf(alice));
        expect(post.activity).toMatchObject({
          type: 'Accept',
          actor: alice.actor,
          object: uri,
        });
        expect(all(post.activity.to)).toEqual([stranger.person.id]);
        expect(post.activity).not.toHaveProperty('cc');
      },
    );

    it.each([
      ['', true],
      [', also under the chat key in use', false],
    ])(
      'notices within five minutes that a friend there started over, and writes under their new keys%s',
      async (_, newKey) => {
        const cy = await someoneNew();
        const { alice, id } = await friendOf(cy);
        const before = await alice.send(id, 'до');
        await arrival(cy.server, `${uriOf(before)}#create`);

        cy.reset();
        t.clock.advance(6 * 60_000);
        // Her device still goes by the record it has: the server refuses a
        // key wrapped to it, and the device reads the new one.
        const after = await alice.send(id, 'після', { newKey });

        expect(alice.warnings).toEqual([
          { actor: cy.person.id, keyVersion: 2 },
        ]);
        expect(after.keyId).not.toBe(before.keyId);
        const post = await arrival(cy.server, `${uriOf(after)}#create`);
        expect(
          (await readBy(cy, alice, carried(post.activity).content)).text,
        ).toBe('після');
      },
    );

    it('has no keys of someone on software that is not Pletyvo, opens no conversation and sends them nothing', async () => {
      const other = await server();
      const alice = await device();
      // Even a friend.
      await befriendRemote(t, alice.person, other);
      const ask = { path: '/e2ee/keys/remote', signedBy: keyOf(alice) };

      const keys = await keysOf(alice, other).expect(404);
      expect(keys.body.errorCode).toBe('E2EE_NOT_AVAILABLE');
      const opened = await openWith(alice, other).expect(404);
      expect(opened.body.errorCode).toBe('E2EE_NOT_AVAILABLE');
      expect(asks(other)).toEqual([ask, ask]);

      // Some software answers any address with a page of its own.
      other.serve('/e2ee/keys/remote', { page: 'Welcome!' });
      const page = await keysOf(alice, other).expect(404);
      expect(page.body.errorCode).toBe('E2EE_NOT_AVAILABLE');
      // Or with a record of someone else.
      other.serve(
        '/e2ee/keys/remote',
        (await bo.get(t, `/e2ee/keys/${name(alice)}`)).body,
      );
      expect((await keysOf(alice, other).expect(404)).body.errorCode).toBe(
        'E2EE_NOT_AVAILABLE',
      );

      const list = await http()
        .get('/api/v1/conversations')
        .set(alice.person.auth)
        .expect(200);
      expect(list.body.items).toEqual([]);
      expect(
        other.posts.filter((post) => post.activity.type === 'Create'),
      ).toEqual([]);
    });

    it('tells a person other servers cannot see that they cannot write there, and asks nothing in their name', async () => {
      const cy = await someoneNew();
      const hidden = await device();
      const friend = await device();
      await hide(hidden);

      for (const refused of [
        await keysOf(hidden, cy).expect(422),
        await openWith(hidden, cy).expect(422),
      ])
        expect(refused.body.errorCode).toBe('MESSAGES_PROFILE_NOT_FEDERATED');
      expect(asks(cy.server)).toEqual([]);

      // People of their own server see them, and they write to each other.
      const { id } = await hidden.open(name(friend));
      await hidden.send(id, 'тут можна');
      expect((await friend.read(id)).at(-1)?.payload?.text).toBe('тут можна');
    });

    it('keeps writing to a friend there after hiding their profile, whose server alone gets their key record', async () => {
      const { alice, id } = await friendOfBo();
      await hide(alice);

      const sent = await alice.send(id, 'для друга');
      const post = await arrival(remote, `${uriOf(sent)}#create`);
      expect(
        (await readBy(bo, alice, carried(post.activity).content)).text,
      ).toBe('для друга');
      // Not to someone else there, who is no friend of theirs.
      const path = `/e2ee/keys/${name(alice)}`;
      expect((await asNeighbour(path)).status).toBe(404);
      expect((await keysOf(alice, bo)).status).toBe(200);
    });

    it('sends nothing more from a person who hid their profile since to who is no friend there, except what takes a message back', async () => {
      const { alice, id } = await friendOfBo();
      const first = await alice.send(id, 'видно');
      await arrival(remote, `${uriOf(first)}#create`);
      const sealed = await alice.seal(id, 'вже ні');
      const { envelope } = await createChatKey({
        creator: {
          actor: alice.actor,
          keyVersion: alice.keyVersion,
          keys: alice.keys,
        },
        members: [alice.record, bo.record],
      });
      const asked = asks(remote).length;

      await hide(alice);
      await unfriend(alice, bo);

      const send = await http()
        .post(`/api/v1/conversations/${id}/messages`)
        .set(alice.person.auth)
        .send(sealed)
        .expect(422);
      expect(send.body.errorCode).toBe('MESSAGES_PROFILE_NOT_FEDERATED');
      const key = await http()
        .post(`/api/v1/conversations/${id}/keys`)
        .set(alice.person.auth)
        .send({ envelope: envelopeToJson(envelope) })
        .expect(422);
      expect(key.body.errorCode).toBe('MESSAGES_PROFILE_NOT_FEDERATED');
      expect(asks(remote)).toHaveLength(asked);
      // What they have is still theirs to open and read.
      expect((await openWith(alice, bo).expect(200)).body.id).toBe(id);
      expect((await alice.read(id)).map((row) => row.payload?.text)).toEqual([
        'видно',
      ]);

      // A message whose turn comes only now is not sent: the Delete that
      // follows in the conversation's order arrives with nothing before it.
      await t.app
        .get(MessageFederation)
        .sent({ conversationId: id, messageId: first.id }, {
          message: { id: randomUUID(), key: `conversation:${id}` },
          signal: new AbortController().signal,
        } as OutboxHandlerContext);
      await remove(alice, id, first);
      await arrival(remote, `${uriOf(first)}#delete`);
      expect(
        sentBy(alice, remote).filter((each) => String(each).includes(first.id)),
      ).toEqual([`${uriOf(first)}#create`, `${uriOf(first)}#delete`]);
    });

    it('does not send a message that was deleted before its turn', async () => {
      const { alice, id } = await friendOfBo();
      const gone = await alice.send(id, 'поспішила');
      await arrival(remote, `${uriOf(gone)}#create`);
      await remove(alice, id, gone);
      await arrival(remote, `${uriOf(gone)}#delete`);

      // Its turn comes again, as for a message recorded and not yet sent.
      await t.app
        .get(MessageFederation)
        .sent({ conversationId: id, messageId: gone.id }, {
          message: { id: randomUUID(), key: `conversation:${id}` },
          signal: new AbortController().signal,
        } as OutboxHandlerContext);
      const next = await alice.send(id, 'ось так');
      await arrival(remote, `${uriOf(next)}#create`);

      expect(
        sentBy(alice, remote).filter((each) => String(each).includes('/e2ee/')),
      ).toEqual([
        `${uriOf(gone)}#create`,
        `${uriOf(gone)}#delete`,
        `${uriOf(next)}#create`,
      ]);
    });
  });

  describe('from another server', () => {
    /** Tests here deliver, wait and read several times over. */
    const LONG = 30_000;
    /** What stores a message, and the inbox listener that hands it one. */
    let receive: ReturnType<typeof watchReceive>;
    let created: ReturnType<typeof watchCreated>;
    const watchReceive = () =>
      vi.spyOn(t.app.get(ConversationsService), 'receive');
    const watchCreated = () => vi.spyOn(t.app.get(RemoteMessages), 'created');

    beforeEach(() => {
      receive = watchReceive();
      created = watchCreated();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const eventually = <T>(check: () => T | Promise<T>) =>
      vi.waitFor(check, { timeout: 4000, interval: 50 });
    const inboxOf = (of: Device) => `/users/${name(of)}/inbox`;
    /** The activity, signed by its person's server, POSTed to an inbox here. */
    const push = async (
      from: RemotePletyvo,
      activity: object,
      inbox = '/inbox',
    ) => expect(await deliver(t, from.server, inbox, activity)).toBe(202);
    /**
     * `from` writes `text` to the person and their server delivers it:
     * the message, and what this server made of it (with the conversation
     * it is in, when it was stored).
     */
    const arrives = async (
      from: RemotePletyvo,
      to: Device,
      text: string,
      options: Parameters<RemotePletyvo['sealedTo']>[2] = {},
    ) => {
      const sealed = await from.sealedTo(to.record, text, options);
      return { sealed, ...(await taken(from, to, sealed)) };
    };
    /**
     * Delivers a message already sealed, and waits until the listener is
     * done with it: what this server made of it (`ignored` when it was
     * never taken for a message to store).
     */
    const taken = async (
      from: RemotePletyvo,
      to: Device,
      sealed: SealedMessage,
      activity: object = from.message(sealed, to.actor),
    ) => {
      const before = created.mock.results.length;
      const stored = receive.mock.results.length;
      await push(from, activity, inboxOf(to));
      await eventually(() =>
        expect(created.mock.results.length).toBeGreaterThan(before),
      );
      await created.mock.results[before].value;
      const result = receive.mock.results.at(stored);
      const made = result ? ((await result.value) as ReceiveResult) : null;
      return {
        outcome: made?.outcome ?? ('ignored' as const),
        id: made?.outcome === 'stored' ? made.conversation.id : '',
      };
    };
    /** What the person's device reads in the conversation, oldest first. */
    const texts = async (of: Device, id: string) =>
      (await of.read(id)).map((row) => row.payload?.text ?? null).reverse();
    const stateOf = async (of: Device, id: string) =>
      (
        await http()
          .get(`/api/v1/conversations/${id}`)
          .set(of.person.auth)
          .expect(200)
      ).body.state as string;
    const chatKeys = (of: Device, id: string) =>
      http()
        .get(`/api/v1/conversations/${id}/keys`)
        .set(of.person.auth)
        .expect(200);
    const fileLink = (of: Device, id: string, attachmentId: string) =>
      http()
        .get(`/api/v1/conversations/${id}/attachments/${attachmentId}`)
        .set(of.person.auth);
    /** A GET of a chat key, a page of the outbox or a file, in the person's name. */
    const asked = (of: Device, path: string) => ({
      path,
      signedBy: keyOf(of),
    });
    const outboxAsk = (of: Device, after?: SealedMessage) =>
      asked(
        of,
        `/e2ee/outbox/remote?limit=100${after ? `&after=${after.uri.slice(after.uri.lastIndexOf('/') + 1)}` : ''}`,
      );
    const keyAsk = (of: Device, sealed: SealedMessage) =>
      asked(of, `/e2ee/chat-keys/${sealed.keyId}`);
    /** A tab of the person's, listening. */
    const tab = async (of: Device) => {
      const reader = await EventReader.open(live, of.person.access);
      readers.push(reader);
      expect(reader.response.status).toBe(200);
      return reader;
    };
    const next = (stream: EventReader, event: string) =>
      stream.next((each) => each.event === event);
    /** A browser of the person's that takes push. */
    const browser = async (of: Device) => {
      browsers += 1;
      const taking = new FakeBrowser(`${pushService.base}/push/${browsers}`);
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
      pushService
        .to(new URL(to.endpoint).pathname)
        .map(({ body }) => to.decrypt(body) as Record<string, unknown>);
    /**
     * Someone new asks the person to be friends, and that push has reached
     * their browser with nothing left in the queue: what a message before
     * it would have pushed is there by now too.
     */
    const afterAnotherPush = async (whom: Device, to: FakeBrowser) => {
      const before = pushed(to).filter(
        (each) => each.type === 'friend_request',
      ).length;
      const asker = await registerUser(t);
      await http()
        .post('/api/v1/friends/requests')
        .set(asker.auth)
        .send({ address: name(whom) })
        .expect(200);
      const queue: Queue = t.app.get(getQueueToken(PUSH_QUEUE));
      await eventually(async () => {
        expect(
          pushed(to).filter((each) => each.type === 'friend_request'),
        ).toHaveLength(before + 1);
        const counts = await queue.getJobCounts('waiting', 'active', 'delayed');
        expect(counts).toEqual({ waiting: 0, active: 0, delayed: 0 });
      });
    };
    const unblock = (by: Device, who: RemotePletyvo) =>
      http()
        .delete(`/api/v1/blocks/${who.person.handle}`)
        .set(by.person.auth)
        .expect(204);
    const textFile = (name: string, text: string) => ({
      name,
      type: 'text/plain',
      bytes: new TextEncoder().encode(text),
    });

    it(
      'stores a friend`s message, fetches its chat key from their server, and tells her tabs and browser',
      async () => {
        const { alice, id } = await friendOfBo();
        const hers = await tab(alice);
        const phone = await browser(alice);
        const before = asks(remote).length;

        const sealed = await bo.sealedTo(alice.record, 'Привіт, Алісо 👋');
        await push(bo, bo.message(sealed, alice.actor), inboxOf(alice));

        expect(await next(hers, 'message')).toEqual({
          event: 'message',
          data: { conversationId: id, messageId: expect.any(String) },
        });
        expect(await next(hers, 'chat_key')).toEqual({
          event: 'chat_key',
          data: { conversationId: id, keyId: sealed.keyId },
        });
        // Asked of Bo's server in her name; his record is here already.
        expect(asks(remote).slice(before)).toEqual([keyAsk(alice, sealed)]);

        const rows = await alice.read(id);
        expect(rows.map((row) => row.payload?.text)).toEqual([
          'Привіт, Алісо 👋',
        ]);
        expect(rows[0].view).toMatchObject({
          mine: false,
          senderUri: bo.person.id,
          clientId: sealed.clientId,
          keyId: sealed.keyId,
          ciphertext: sealed.ciphertext,
          attachments: [],
          deletedAt: null,
        });
        const [told] = await eventually(() => {
          const got = pushed(phone);
          expect(got).toHaveLength(1);
          return got;
        });
        expect(told).toMatchObject({
          id,
          type: 'message',
          title: 'Remote Person',
          // In her language: a new account's is Ukrainian.
          body: 'Нове повідомлення',
          url: `/messages/${id}`,
        });
        expect(JSON.stringify(told)).not.toContain(sealed.ciphertext);
      },
      LONG,
    );

    it(
      'takes the retention a friend`s message sets, for this server`s copy too',
      async () => {
        const { alice, id } = await friendOfBo();
        const sealed = await bo.sealedTo(alice.record, 'notice');
        const activity = bo.message(sealed, alice.actor, {
          content: JSON.stringify({
            v: 1,
            clientId: sealed.clientId,
            keyId: sealed.keyId,
            ciphertext: sealed.ciphertext,
            attachments: [],
            retention: '30m',
            chatRetention: {
              value: '30m',
              chosenAt: new Date().toISOString(),
            },
          }),
        });
        expect((await taken(bo, alice, sealed, activity)).outcome).toBe(
          'stored',
        );
        const chat = await http()
          .get(`/api/v1/conversations/${id}`)
          .set(alice.person.auth)
          .expect(200);
        expect(chat.body.messageRetention).toBe('30m');
        const [row] = await alice.read(id);
        expect(row.view).toMatchObject({
          clientId: sealed.clientId,
          retention: '30m',
          expiresAt: expect.any(String),
        });
      },
      LONG,
    );

    it(
      'stores a message once, however often it comes',
      async () => {
        const { alice, id } = await friendOfBo();
        const sealed = await bo.sealedTo(alice.record, 'раз');
        const activity = bo.message(sealed, alice.actor);

        expect((await taken(bo, alice, sealed, activity)).outcome).toBe(
          'stored',
        );
        // The same activity again, and the same message in another one.
        await push(bo, activity, inboxOf(alice));
        const again = { ...activity, id: `${sealed.uri}#again` };
        expect((await taken(bo, alice, sealed, again)).outcome).toBe(
          'duplicate',
        );

        expect(await texts(alice, id)).toEqual(['раз']);
      },
      LONG,
    );

    it(
      'keeps a message whose chat key is not here yet, and reads it once the key can be fetched',
      async () => {
        const { alice, id } = await friendOfBo();

        // Bo's server does not have the envelope yet: a 404.
        const got = await arrives(bo, alice, 'ключ запізнився', {
          served: false,
        });
        expect(got.outcome).toBe('stored');
        await eventually(() =>
          expect(asks(remote)).toContainEqual(keyAsk(alice, got.sealed)),
        );

        const missing = await chatKeys(alice, id);
        expect(missing.body).toMatchObject({
          items: [],
          missingKeyIds: [got.sealed.keyId],
        });
        const [row] = await alice.read(id);
        expect(row.view).toMatchObject({
          keyId: got.sealed.keyId,
          ciphertext: got.sealed.ciphertext,
        });
        expect(row.payload).toBeNull();

        // Nor when that server fails: her own keys are answered anyway.
        remote.serve(`/e2ee/chat-keys/${got.sealed.keyId}`, 503);
        expect((await chatKeys(alice, id)).body.missingKeyIds).toEqual([
          got.sealed.keyId,
        ]);

        bo.serveChatKey(got.sealed.key.envelope);
        const healed = await chatKeys(alice, id);
        expect(healed.body.missingKeyIds).toEqual([]);
        expect(healed.body.items).toMatchObject([
          {
            envelope: { keyId: got.sealed.keyId, creator: bo.person.id },
            creatorRecord: { actor: bo.person.id, keyVersion: 1 },
          },
        ]);
        expect(await texts(alice, id)).toEqual(['ключ запізнився']);
      },
      LONG,
    );

    it(
      'asks again for chat keys that are not here, also past five that never come',
      async () => {
        const { alice, id } = await friendOfBo();
        const lost: SealedMessage[] = [];
        for (let i = 0; i < 6; i++)
          lost.push(
            (await arrives(bo, alice, `${i}`, { served: false })).sealed,
          );
        // Only the last of them by id ever comes.
        const late = lost.toSorted((a, b) => (a.keyId < b.keyId ? -1 : 1))[5];
        bo.serveChatKey(late.key.envelope);

        let missing: string[] = [];
        for (let tries = 0; tries < 30; tries++) {
          missing = (await chatKeys(alice, id)).body.missingKeyIds;
          if (!missing.includes(late.keyId)) break;
        }

        expect(missing).toHaveLength(5);
        expect(missing).not.toContain(late.keyId);
      },
      LONG,
    );

    it(
      'fetches with a chat key the record of the key version it is signed under, when it has none',
      async () => {
        const cy = await someoneNew();
        const alice = await device();
        // Written under Cy's first keys, before they started over.
        const old = await cy.sealedTo(alice.record, 'ще під першими');
        cy.reset();
        // Her server learns of Cy's second record alone.
        await befriendRemote(t, alice.person, cy.server);
        const { id } = await alice.open(cy.person.handle);

        expect((await taken(cy, alice, old)).outcome).toBe('stored');

        await eventually(() =>
          expect(asks(cy.server)).toContainEqual(
            asked(alice, '/e2ee/keys/remote?version=1'),
          ),
        );
        await eventually(async () =>
          expect((await chatKeys(alice, id)).body.items).toMatchObject([
            {
              envelope: { keyId: old.keyId, creatorKeyVersion: 1 },
              creatorRecord: { actor: cy.person.id, keyVersion: 1 },
            },
          ]),
        );
        // What Cy has now is still their current one.
        const current = await http()
          .get(`/api/v1/e2ee/keys/${cy.person.handle}`)
          .set(alice.person.auth)
          .expect(200);
        expect(current.body.record.keyVersion).toBe(2);
      },
      LONG,
    );

    it(
      'lists a chat key from another server only once it has its creator`s record: until then the key is one that is missing',
      async () => {
        const cy = await someoneNew();
        const alice = await device();
        const old = await cy.sealedTo(alice.record, 'ще під першими');
        cy.reset();
        await befriendRemote(t, alice.person, cy.server);
        const { id } = await alice.open(cy.person.handle);
        // For now Cy's server answers no record of the first keys.
        cy.keyRecordStatus = 404;

        expect((await taken(cy, alice, old)).outcome).toBe('stored');
        await eventually(() =>
          expect(asks(cy.server)).toContainEqual(
            asked(alice, '/e2ee/keys/remote?version=1'),
          ),
        );
        // A device can't check an envelope without that record, and is
        // told of a key the moment it is stored: so it is not stored yet.
        const waiting = await chatKeys(alice, id);
        expect(waiting.body.items).toEqual([]);
        expect(waiting.body.missingKeyIds).toEqual([old.keyId]);

        cy.keyRecordStatus = null;
        const there = await chatKeys(alice, id);
        expect(there.body.items).toMatchObject([
          {
            envelope: { keyId: old.keyId, creatorKeyVersion: 1 },
            creatorRecord: { actor: cy.person.id, keyVersion: 1 },
          },
        ]);
        expect(there.body.missingKeyIds).toEqual([]);
      },
      LONG,
    );

    it(
      'a stranger`s first message opens a request, pushed once; a sixth message and one with files are not kept',
      async () => {
        const cy = await someoneNew();
        const alice = await device();
        const hers = await tab(alice);
        const phone = await browser(alice);

        const first = await arrives(cy, alice, 'добрий день');
        expect(first.outcome).toBe('stored');
        const { id } = first;
        const key = first.sealed.key;

        expect(await next(hers, 'chat_request')).toEqual({
          event: 'chat_request',
          data: { conversationId: id },
        });
        const requests = await http()
          .get('/api/v1/conversations?list=requests')
          .set(alice.person.auth)
          .expect(200);
        expect(requests.body.items).toMatchObject([
          {
            id,
            state: 'request_received',
            with: { handle: cy.person.handle },
          },
        ]);
        const [told] = await eventually(() => {
          const got = pushed(phone);
          expect(got).toHaveLength(1);
          return got;
        });
        expect(told).toMatchObject({
          id,
          type: 'message',
          body: 'Хоче вам написати',
          url: `/messages/${id}`,
        });

        const withFile = await arrives(cy, alice, 'і файл', {
          key,
          files: [textFile('a.txt', 'вміст')],
        });
        expect(withFile.outcome).toBe('dropped');
        for (const text of ['два', 'три', 'чотири', 'пʼять'])
          expect((await arrives(cy, alice, text, { key })).outcome).toBe(
            'stored',
          );
        expect((await arrives(cy, alice, 'шосте', { key })).outcome).toBe(
          'dropped',
        );

        expect(await texts(alice, id)).toEqual([
          'добрий день',
          'два',
          'три',
          'чотири',
          'пʼять',
        ]);
        // The request was pushed, and none of what followed.
        await afterAnotherPush(alice, phone);
        expect(pushed(phone).map((each) => each.type)).toEqual([
          'message',
          'friend_request',
        ]);
      },
      LONG,
    );

    it(
      'once she accepts, their server is told, and files and more messages are kept',
      async () => {
        const cy = await someoneNew();
        const alice = await device();
        const first = await arrives(cy, alice, 'можна?');
        const { id } = first;
        const key = first.sealed.key;

        await http()
          .post(`/api/v1/conversations/${id}/accept`)
          .set(alice.person.auth)
          .expect(200);
        const post = await arrival(
          cy.server,
          `${base}/e2ee/conversations/${id}#accept`,
        );
        expect(post.activity).toMatchObject({
          type: 'Accept',
          actor: alice.actor,
          object: first.sealed.uri,
        });

        const bytes = new TextEncoder().encode('список');
        const more = await arrives(cy, alice, 'ось список', {
          key,
          files: [{ name: 'список.txt', type: 'text/plain', bytes }],
        });
        expect(more.outcome).toBe('stored');
        for (const text of ['3', '4', '5', '6', '7'])
          expect((await arrives(cy, alice, text, { key })).outcome).toBe(
            'stored',
          );
        expect(await texts(alice, id)).toHaveLength(7);
      },
      LONG,
    );

    it(
      'an Accept from the person she asked makes her request a chat, and tells her tabs',
      async () => {
        const cy = await someoneNew();
        const alice = await device();
        const { id, state } = await alice.open(cy.person.handle);
        expect(state).toBe('request_sent');
        const sent = await alice.send(id, 'можна вам написати?');
        await arrival(cy.server, `${uriOf(sent)}#create`);
        const hers = await tab(alice);
        const ignored = vi.spyOn(t.app.get(InboxHandlers), 'ignore');

        // Somebody else on their server has nothing to accept.
        expect(
          await deliver(
            t,
            cy.server,
            inboxOf(alice),
            {
              ...remoteActivity(cy.server, 'Accept', uriOf(sent)),
              actor: cy.server.neighbourId,
            },
            cy.server.neighbourKeyId,
          ),
        ).toBe(202);
        await until(async () => ignored.mock.calls.length >= 1);
        expect(await stateOf(alice, id)).toBe('request_sent');

        await push(
          cy,
          remoteActivity(cy.server, 'Accept', uriOf(sent)),
          inboxOf(alice),
        );
        expect(await next(hers, 'chat_accepted')).toEqual({
          event: 'chat_accepted',
          data: { conversationId: id },
        });
        expect(await stateOf(alice, id)).toBe('accepted');
      },
      LONG,
    );

    it(
      'their answer accepts her request too, when no Accept came',
      async () => {
        const cy = await someoneNew();
        const alice = await device();
        const { id } = await alice.open(cy.person.handle);
        await alice.send(id, 'можна?');
        const hers = await tab(alice);

        const answer = await arrives(cy, alice, 'так, пишіть');

        expect(answer).toMatchObject({ outcome: 'stored', id });
        expect(await next(hers, 'chat_accepted')).toEqual({
          event: 'chat_accepted',
          data: { conversationId: id },
        });
        expect(await stateOf(alice, id)).toBe('accepted');
        expect(await texts(alice, id)).toEqual(['можна?', 'так, пишіть']);
      },
      LONG,
    );

    it(
      'opening a chat brings what their server never delivered, once a minute at most',
      async () => {
        const cy = await someoneNew();
        const { alice, id } = await friendOf(cy);
        const one = await cy.sealedTo(alice.record, 'раз');
        const { key } = one;
        const lost = [
          one,
          await cy.sealedTo(alice.record, 'два', { key }),
          await cy.sealedTo(alice.record, 'три', { key }),
        ];
        cy.serveOutbox(lost);
        const before = asks(cy.server).length;
        const since = () => asks(cy.server).slice(before);

        expect(await texts(alice, id)).toEqual(['раз', 'два', 'три']);
        expect(since()).toEqual([outboxAsk(alice), keyAsk(alice, one)]);
        expect(receive).toHaveBeenCalledTimes(3);

        // Half a minute later there is more, and nothing is asked.
        const four = await cy.sealedTo(alice.record, 'чотири', { key });
        cy.serveOutbox([...lost, four]);
        t.clock.advance(30_000);
        expect(await texts(alice, id)).toHaveLength(3);
        expect(since()).toHaveLength(2);

        // Nor ever for an older page: that is not opening the chat.
        t.clock.advance(31_000);
        const [newest] = await alice.read(id, { limit: 1 });
        await alice.read(id, { before: newest.view.id });
        expect(since()).toHaveLength(3);
        // The page before that one, the newest, was asked from where it stopped.
        expect(since()[2]).toEqual(outboxAsk(alice, lost[2]));
        expect(await texts(alice, id)).toEqual(['раз', 'два', 'три', 'чотири']);
      },
      LONG,
    );

    it(
      'reads a long outbox page by page',
      async () => {
        const cy = await someoneNew();
        const { alice, id } = await friendOf(cy);
        const first = await cy.sealedTo(alice.record, 'повідомлення 1');
        const { key } = first;
        const sent = [first];
        for (let n = 2; n <= 101; n += 1)
          sent.push(
            await cy.sealedTo(alice.record, `повідомлення ${n}`, { key }),
          );
        cy.serveOutbox(sent);
        const before = asks(cy.server).length;

        const newest = await alice.read(id, { limit: 2 });

        expect(newest.map((row) => row.payload?.text)).toEqual([
          'повідомлення 101',
          'повідомлення 100',
        ]);
        expect(asks(cy.server).slice(before)).toEqual([
          outboxAsk(alice),
          keyAsk(alice, first),
          outboxAsk(alice, sent[99]),
        ]);
        expect(receive).toHaveBeenCalledTimes(101);
      },
      LONG,
    );

    it(
      'an outbox that says the conversation is accepted there accepts her waiting request',
      async () => {
        const cy = await someoneNew();
        const alice = await device();
        const { id } = await alice.open(cy.person.handle);
        await alice.send(id, 'можна?');
        const hers = await tab(alice);

        cy.serveOutbox([], false);
        await alice.read(id);
        expect(await stateOf(alice, id)).toBe('request_sent');

        cy.serveOutbox([], true);
        t.clock.advance(61_000);
        await alice.read(id);
        expect(await next(hers, 'chat_accepted')).toEqual({
          event: 'chat_accepted',
          data: { conversationId: id },
        });
        expect(await stateOf(alice, id)).toBe('accepted');
      },
      LONG,
    );

    it(
      'an outbox that lists a message as deleted empties the one stored here',
      async () => {
        const cy = await someoneNew();
        const { alice, id } = await friendOf(cy);
        const stays = await arrives(cy, alice, 'залишиться');
        const goes = await arrives(cy, alice, 'зникне', {
          key: stays.sealed.key,
        });
        // Also one this server never had: nothing to empty, nothing kept.
        const unseen = await cy.sealedTo(alice.record, 'не дійшло', {
          key: stays.sealed.key,
        });

        cy.serveOutbox([
          stays.sealed,
          { ...goes.sealed, deleted: true },
          { ...unseen, deleted: true },
        ]);
        const rows = (await alice.read(id)).reverse();

        expect(rows.map((row) => row.payload?.text ?? null)).toEqual([
          'залишиться',
          null,
        ]);
        expect(rows[1].view).toMatchObject({
          clientId: goes.sealed.clientId,
          ciphertext: null,
          deletedAt: expect.any(String),
        });
      },
      LONG,
    );

    it(
      'takes nothing from someone she blocked, also once the block is taken back',
      async () => {
        const cy = await someoneNew();
        const { alice, id } = await friendOf(cy);
        const first = await arrives(cy, alice, 'до');
        const { key } = first.sealed;

        await block(alice, cy);
        const before = asks(cy.server).length;
        const since = () => asks(cy.server).slice(before);
        const during = await arrives(cy, alice, 'під час', { key });
        expect(during.outcome).toBe('dropped');
        const unsent = await cy.sealedTo(alice.record, 'і ще', { key });
        cy.serveOutbox([first.sealed, during.sealed, unsent]);
        // Opening the chat asks their server nothing while the block holds.
        expect(await texts(alice, id)).toEqual(['до']);
        expect(since()).toEqual([]);

        await unblock(alice, cy);
        // Which moves past what was sent meanwhile, and keeps none of it.
        await eventually(() =>
          expect(since()).toContainEqual(outboxAsk(alice)),
        );
        expect(await texts(alice, id)).toEqual(['до']);

        const after = await arrives(cy, alice, 'після', { key });
        expect(after.outcome).toBe('stored');
        const late = await cy.sealedTo(alice.record, 'і загублене', { key });
        cy.serveOutbox([
          first.sealed,
          during.sealed,
          unsent,
          after.sealed,
          late,
        ]);
        t.clock.advance(61_000);
        expect(await texts(alice, id)).toEqual(['до', 'після', 'і загублене']);
        expect(since().at(-1)).toEqual(outboxAsk(alice, unsent));
      },
      LONG,
    );

    it(
      'what someone sent while blocked never arrives, also when she had no conversation with them',
      async () => {
        const cy = await someoneNew();
        const alice = await device();
        await block(alice, cy);

        const during = await arrives(cy, alice, 'під час блоку');
        expect(during.outcome).toBe('dropped');
        cy.serveOutbox([during.sealed]);
        const requests = () =>
          http()
            .get('/api/v1/conversations?list=requests')
            .set(alice.person.auth)
            .expect(200);
        expect((await requests()).body.items).toEqual([]);

        await unblock(alice, cy);
        await eventually(() =>
          expect(asks(cy.server)).toContainEqual(outboxAsk(alice)),
        );
        const after = await arrives(cy, alice, 'після', {
          key: during.sealed.key,
        });
        expect(after.outcome).toBe('stored');
        cy.serveOutbox([during.sealed, after.sealed]);

        expect((await requests()).body.items).toMatchObject([
          { id: after.id, state: 'request_received' },
        ]);
        t.clock.advance(61_000);
        expect(await texts(alice, after.id)).toEqual(['після']);
      },
      LONG,
    );

    it(
      'what was sent to a request she declined never arrives, also once she reopens it by writing',
      async () => {
        const cy = await someoneNew();
        const alice = await device();
        const first = await arrives(cy, alice, 'можна?');
        const { id } = first;
        const { key } = first.sealed;
        expect(await texts(alice, id)).toEqual(['можна?']);

        await http()
          .post(`/api/v1/conversations/${id}/decline`)
          .set(alice.person.auth)
          .expect(204);
        const during = await arrives(cy, alice, 'агов?', { key });
        expect(during.outcome).toBe('dropped');
        cy.serveOutbox([first.sealed, during.sealed]);
        t.clock.advance(61_000);
        const before = asks(cy.server).length;
        // Nothing is asked for a request she declined.
        expect(await texts(alice, id)).toEqual([]);
        expect(
          asks(cy.server)
            .slice(before)
            .filter((ask) => ask.path.startsWith('/e2ee/outbox/')),
        ).toEqual([]);

        await alice.send(id, 'добре, пишіть');
        expect(await stateOf(alice, id)).toBe('accepted');
        expect(await texts(alice, id)).toEqual(['добре, пишіть']);

        const after = await arrives(cy, alice, 'дякую', { key });
        expect(after.outcome).toBe('stored');
        const late = await cy.sealedTo(alice.record, 'і загублене', { key });
        cy.serveOutbox([first.sealed, during.sealed, after.sealed, late]);
        t.clock.advance(61_000);
        expect(await texts(alice, id)).toEqual([
          'добре, пишіть',
          'дякую',
          'і загублене',
        ]);
      },
      LONG,
    );

    it(
      'a Delete from its sender empties a message; one from somebody else changes nothing',
      async () => {
        const { alice, id } = await friendOfBo();
        const got = await arrives(bo, alice, 'не те');
        expect(await texts(alice, id)).toEqual(['не те']);
        const hers = await tab(alice);
        const ignored = vi.spyOn(t.app.get(InboxHandlers), 'ignore');

        expect(
          await deliver(
            t,
            remote,
            inboxOf(alice),
            {
              ...remoteActivity(remote, 'Delete', got.sealed.uri),
              actor: remote.neighbourId,
            },
            remote.neighbourKeyId,
          ),
        ).toBe(202);
        await until(async () => ignored.mock.calls.length >= 1);
        expect(await texts(alice, id)).toEqual(['не те']);

        await push(
          bo,
          remoteActivity(remote, 'Delete', got.sealed.uri),
          inboxOf(alice),
        );
        expect(await next(hers, 'message_deleted')).toEqual({
          event: 'message_deleted',
          data: { conversationId: id, messageId: expect.any(String) },
        });
        const [row] = await alice.read(id);
        expect(row.view).toMatchObject({
          clientId: got.sealed.clientId,
          ciphertext: null,
          deletedAt: expect.any(String),
        });
        expect(row.payload).toBeNull();
      },
      LONG,
    );

    it(
      'fetches a file from their server when her device first asks for it, and serves its own copy from then on',
      async () => {
        const cy = await someoneNew();
        const { alice, id } = await friendOf(cy);
        const bytes = new TextEncoder().encode('план на суботу'.repeat(500));
        const got = await arrives(cy, alice, 'ось план', {
          files: [{ name: 'план.txt', type: 'text/plain', bytes }],
        });
        const [announced] = got.sealed.attachments;

        const [row] = await alice.read(id);
        expect(row.view.attachments).toEqual([
          { id: expect.any(String), ref: announced.id, size: announced.size },
        ]);
        const [file] = row.view.attachments;
        const [ref] = row.payload!.attachments;
        expect(ref).toMatchObject({ id: announced.id, name: 'план.txt' });
        const before = asks(cy.server).length;
        const since = () => asks(cy.server).slice(before);
        // Nothing of it is fetched until someone asks.
        expect(asks(cy.server)).not.toContainEqual(
          asked(alice, `/e2ee/files/${announced.id}`),
        );

        expect(await alice.download(id, row.view, ref)).toEqual(bytes);
        expect(since()).toEqual([asked(alice, `/e2ee/files/${announced.id}`)]);

        const link = await fileLink(alice, id, file.id).expect(200);
        expect(link.body).toEqual({
          url: expect.stringMatching(
            /\/e2ee\/(?:[0-9a-f]{3}\/){10}[0-9a-f]{2}\/[0-9a-f]{32}$/,
          ),
          size: announced.size,
        });
        expect(new URL(link.body.url as string).origin).not.toBe(
          cy.server.origin,
        );
        expect(await alice.download(id, row.view, ref)).toEqual(bytes);
        expect(since()).toHaveLength(1);
      },
      LONG,
    );

    it(
      'hands out no file that is not what its message announced, or that their server does not give',
      async () => {
        const cy = await someoneNew();
        const { alice, id } = await friendOf(cy);
        const { key } = await cy.sealedTo(alice.record, 'ключ');
        const announce = async (change: (size: number) => number) => {
          const sealed = await cy.sealedTo(alice.record, 'файл', {
            key,
            files: [textFile('a.txt', 'вміст файлу')],
          });
          const [file] = sealed.attachments;
          sealed.attachments[0] = { ...file, size: change(file.size) };
          expect((await taken(cy, alice, sealed)).outcome).toBe('stored');
          return sealed;
        };
        const longer = await announce((size) => size + 1);
        const shorter = await announce((size) => size - 1);
        const gone = await announce((size) => size);
        cy.server.serve(`/e2ee/files/${gone.attachments[0].id}`, 404);
        const failing = await announce((size) => size);
        cy.server.serve(`/e2ee/files/${failing.attachments[0].id}`, 503);

        const rows = await alice.read(id);
        expect(rows).toHaveLength(4);
        for (const sealed of [longer, shorter, gone, failing]) {
          const row = rows.find(
            (each) => each.view.clientId === sealed.clientId,
          )!;
          const refused = await fileLink(
            alice,
            id,
            row.view.attachments[0].id,
          ).expect(502);
          expect(refused.body.errorCode).toBe('ATTACHMENT_UNAVAILABLE');
        }
      },
      LONG,
    );

    it(
      'stores a friend`s message for a person who hid their profile',
      async () => {
        const { alice, id } = await friendOfBo();
        await hide(alice);
        expect((await arrives(bo, alice, 'бачу тебе')).outcome).toBe('stored');
        expect(await texts(alice, id)).toEqual(['бачу тебе']);
      },
      LONG,
    );

    it(
      'ignores on purpose what is no message for one person here who can take it',
      async () => {
        const { alice, id } = await friendOfBo();
        const carol = await device();
        const hidden = await device();
        await hide(hidden);
        const without = await registerUser(t);
        const ignored = vi.spyOn(t.app.get(InboxHandlers), 'ignore');
        const failed = vi.spyOn(t.app.get(InboxHandlers), 'failed');
        const sealed = () => bo.sealedTo(alice.record, 'ні');
        const changed = async (changes: Record<string, unknown>) =>
          bo.message(await sealed(), alice.actor, changes);

        const refused = [
          await changed({ mediaType: 'text/plain' }),
          await changed({ to: [alice.actor, carol.actor] }),
          await changed({ cc: 'https://www.w3.org/ns/activitystreams#Public' }),
          await changed({ attributedTo: remote.neighbourId }),
          await changed({ id: `${elsewhere.origin}/e2ee/messages/1` }),
          await changed({ content: '{"v":2}' }),
          bo.message(await bo.sealedTo(hidden.record, 'ні'), hidden.actor),
          bo.message(await sealed(), actorUri(t, without)),
        ];
        for (const activity of refused) await push(bo, activity);
        await until(async () => ignored.mock.calls.length >= refused.length);

        // One that is: so those were looked at, and turned away.
        expect((await arrives(bo, alice, 'а це так')).outcome).toBe('stored');
        expect(receive).toHaveBeenCalledTimes(1);
        expect(failed).not.toHaveBeenCalled();
        expect(await texts(alice, id)).toEqual(['а це так']);
        for (const person of [hidden.person, without])
          for (const list of ['chats', 'requests']) {
            const res = await http()
              .get(`/api/v1/conversations?list=${list}`)
              .set(person.auth)
              .expect(200);
            expect(res.body.items).toEqual([]);
          }
      },
      LONG,
    );

    it(
      'asks other servers nothing in the name of a person who hid their profile since, of who is no friend, and takes nothing for them',
      async () => {
        const cy = await someoneNew();
        const { alice, id } = await friendOf(cy);
        const got = await arrives(cy, alice, 'з файлом', {
          files: [textFile('a.txt', 'вміст')],
          served: false,
        });
        await eventually(() =>
          expect(asks(cy.server)).toContainEqual(keyAsk(alice, got.sealed)),
        );
        cy.serveChatKey(got.sealed.key.envelope);
        const unsent = await cy.sealedTo(alice.record, 'не дійшло', {
          key: got.sealed.key,
        });
        cy.serveOutbox([got.sealed, unsent]);

        await hide(alice);
        await unfriend(alice, cy);
        const before = asks(cy.server).length;
        const ignored = vi.spyOn(t.app.get(InboxHandlers), 'ignore');
        await push(cy, cy.message(unsent, alice.actor));
        await until(async () => ignored.mock.calls.length >= 1);

        const rows = await alice.read(id);
        expect(rows.map((row) => row.payload)).toEqual([null]);
        const refused = await fileLink(
          alice,
          id,
          rows[0].view.attachments[0].id,
        ).expect(502);
        expect(refused.body.errorCode).toBe('ATTACHMENT_UNAVAILABLE');
        expect(asks(cy.server).slice(before)).toEqual([]);
        expect(receive).toHaveBeenCalledTimes(1);
      },
      LONG,
    );
  });

  describe('reactions to messages', () => {
    const LONG = 30_000;
    /** The inbox listeners of reactions: each delivery is done once they are. */
    let reacted: ReturnType<typeof watchReacted>;
    let undone: ReturnType<typeof watchUndone>;
    const watchReacted = () => vi.spyOn(t.app.get(RemoteMessages), 'reacted');
    const watchUndone = () => vi.spyOn(t.app.get(InboxHandlers), 'undo');

    beforeEach(() => {
      reacted = watchReacted();
      undone = watchUndone();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const eventually = <T>(check: () => T | Promise<T>) =>
      vi.waitFor(check, { timeout: 4000, interval: 50 });
    const inboxOf = (of: Device) => `/users/${name(of)}/inbox`;
    const sealedReaction = () => toBase64Url(randomBytes(284));
    const all = (value: unknown) => [value ?? []].flat();
    const reactionPath = (id: string, messageId: string) =>
      `/api/v1/conversations/${id}/messages/${messageId}/reaction`;
    /** Delivers the activity and waits for what `spy` made of it. */
    const handled = async <T>(
      spy: { mock: { results: { value: unknown }[] } },
      from: RemotePletyvo,
      activity: object,
      inbox: string,
    ): Promise<T> => {
      const before = spy.mock.results.length;
      expect(await deliver(t, from.server, inbox, activity)).toBe(202);
      await eventually(() =>
        expect(spy.mock.results.length).toBeGreaterThan(before),
      );
      return (await spy.mock.results[before].value) as T;
    };
    /** Bo writes to Alice; the message as stored here, by its row. */
    const fromBo = async () => {
      const { alice, id } = await friendOfBo();
      const sealed = await bo.sealedTo(alice.record, 'Реагуй');
      await deliver(t, remote, inboxOf(alice), bo.message(sealed, alice.actor));
      const row = await eventually(async () => {
        const [got] = await alice.read(id);
        expect(got?.view).toBeDefined();
        return got.view;
      });
      return { alice, id, sealed, row };
    };
    const emojiReact = (
      from: RemotePletyvo,
      messageUri: string,
      to: string,
      keyId: string,
      changes: Record<string, unknown> = {},
    ) => ({
      '@context': [
        'https://www.w3.org/ns/activitystreams',
        { EmojiReact: 'http://litepub.social/ns#EmojiReact' },
      ],
      id: `${from.server.origin}/e2ee/reactions/${randomUUID()}`,
      type: 'EmojiReact',
      actor: from.server.actorId,
      to,
      object: messageUri,
      mediaType: MESSAGE_MEDIA_TYPE,
      content: JSON.stringify({ v: 1, keyId, ciphertext: sealedReaction() }),
      published: new Date().toISOString(),
      ...changes,
    });
    const undo = (
      from: RemotePletyvo,
      react: { id: string; object: string },
      to: string,
      published = new Date().toISOString(),
    ) => ({
      '@context': [
        'https://www.w3.org/ns/activitystreams',
        { EmojiReact: 'http://litepub.social/ns#EmojiReact' },
      ],
      id: `${react.id}#undo`,
      type: 'Undo',
      actor: from.server.actorId,
      to,
      object: {
        id: react.id,
        type: 'EmojiReact',
        actor: from.server.actorId,
        object: react.object,
      },
      published,
    });
    const reactionsOf = async (of: Device, id: string, messageId: string) =>
      (
        await http()
          .get(`/api/v1/conversations/${id}/messages/${messageId}/reactions`)
          .set(of.person.auth)
          .expect(200)
      ).body.items as { actorUri: string; mine: boolean; ciphertext: string }[];

    it(
      'sends a reaction to the other person`s server after its message, and its Undo',
      async () => {
        const { alice, id } = await friendOfBo();
        const sent = await alice.send(id, 'реагуй на своє');
        await arrival(remote, `${uriOf(sent)}#create`);
        const ciphertext = sealedReaction();
        await http()
          .put(reactionPath(id, sent.id))
          .set(alice.person.auth)
          .send({ keyId: sent.keyId, ciphertext })
          .expect(200);

        const react = await remote.waitFor(
          (activity) =>
            activity.type === 'EmojiReact' && activity.object === uriOf(sent),
        );
        const post = remote.posts.find((each) => each.activity === react)!;
        expect(post.path).toBe(remote.inboxPath);
        expect(post.signedBy).toBe(keyOf(alice));
        expect(react).toMatchObject({
          actor: alice.actor,
          object: uriOf(sent),
          mediaType: MESSAGE_MEDIA_TYPE,
        });
        expect(String(react.id)).toMatch(`${base}/e2ee/reactions/`);
        expect(JSON.parse(react.content as string)).toEqual({
          v: 1,
          keyId: sent.keyId,
          ciphertext,
        });
        expect(all(react.to)).toEqual([bo.person.id]);
        expect(react).not.toHaveProperty('cc');

        await http()
          .delete(reactionPath(id, sent.id))
          .set(alice.person.auth)
          .expect(200);
        const undone = await arrival(remote, `${String(react.id)}#undo`);
        expect(undone.activity).toMatchObject({
          type: 'Undo',
          actor: alice.actor,
          object: { id: react.id, object: uriOf(sent) },
        });
      },
      LONG,
    );

    it(
      'stores a reaction of the other person from their server, and takes it back with its Undo',
      async () => {
        const { alice, id, sealed, row } = await fromBo();
        const hers = await EventReader.open(live, alice.person.access);
        readers.push(hers);
        const react = emojiReact(bo, sealed.uri, alice.actor, sealed.keyId);
        await handled(reacted, bo, react, inboxOf(alice));
        expect(
          await hers.next((each) => each.event === 'message_reaction'),
        ).toEqual({
          event: 'message_reaction',
          data: { conversationId: id, messageId: row.id },
        });
        expect(await reactionsOf(alice, id, row.id)).toEqual([
          expect.objectContaining({ actorUri: bo.person.id, mine: false }),
        ]);
        // Her page carries it too, with its ciphertext as Bo's server sent it.
        const [read] = await alice.read(id);
        expect(read.view.reactions).toEqual([
          expect.objectContaining({
            actorUri: bo.person.id,
            ciphertext: JSON.parse(react.content).ciphertext,
          }),
        ]);

        // An Undo of another reaction, from before it, leaves this one.
        await handled(
          undone,
          bo,
          undo(
            bo,
            {
              id: `${remote.origin}/e2ee/reactions/${randomUUID()}`,
              object: sealed.uri,
            },
            alice.actor,
            new Date(Date.now() - 60_000).toISOString(),
          ),
          inboxOf(alice),
        );
        expect(await reactionsOf(alice, id, row.id)).toHaveLength(1);

        await handled(undone, bo, undo(bo, react, alice.actor), inboxOf(alice));
        expect(await reactionsOf(alice, id, row.id)).toEqual([]);
      },
      LONG,
    );

    it(
      'fetches the chat key a reaction is sealed under, when it is not here',
      async () => {
        const { alice, id, sealed, row } = await fromBo();
        // Bo's device made a new chat key, and reacted before writing under it.
        const made = await createChatKey({
          creator: bo.holder,
          members: [bo.record, alice.record],
        });
        bo.serveChatKey(made.envelope);
        const keyId = made.envelope.keyId;
        await handled(
          reacted,
          bo,
          emojiReact(bo, sealed.uri, alice.actor, keyId),
          inboxOf(alice),
        );
        expect(await reactionsOf(alice, id, row.id)).toEqual([
          expect.objectContaining({ keyId }),
        ]);
        await eventually(async () => {
          const keys = (
            await http()
              .get(`/api/v1/conversations/${id}/keys`)
              .set(alice.person.auth)
              .expect(200)
          ).body.items as { envelope: { keyId: string } }[];
          expect(keys.map((key) => key.envelope.keyId)).toContain(keyId);
        });
      },
      LONG,
    );

    it(
      'asks again for a reaction`s chat key its server did not give at first',
      async () => {
        const { alice, id, sealed, row } = await fromBo();
        const made = await createChatKey({
          creator: bo.holder,
          members: [bo.record, alice.record],
        });
        const keyId = made.envelope.keyId;
        // Not served yet: the fetch that comes with the reaction fails.
        await handled(
          reacted,
          bo,
          emojiReact(bo, sealed.uri, alice.actor, keyId),
          inboxOf(alice),
        );
        expect(await reactionsOf(alice, id, row.id)).toHaveLength(1);
        const keysOf = async () =>
          (
            await http()
              .get(`/api/v1/conversations/${id}/keys`)
              .set(alice.person.auth)
              .expect(200)
          ).body as {
            items: { envelope: { keyId: string } }[];
            missingKeyIds: string[];
          };
        expect((await keysOf()).missingKeyIds).toContain(keyId);

        bo.serveChatKey(made.envelope);
        await eventually(async () => {
          const keys = await keysOf();
          expect(keys.items.map((key) => key.envelope.keyId)).toContain(keyId);
          expect(keys.missingKeyIds).not.toContain(keyId);
        });
      },
      LONG,
    );

    it(
      'keeps out a reaction older than one taken back, when it comes late',
      async () => {
        const { alice, id, sealed, row } = await fromBo();
        // Reaction A waits to be tried again; B replaces it and is taken back.
        const a = emojiReact(bo, sealed.uri, alice.actor, sealed.keyId, {
          published: new Date(Date.now() - 60_000).toISOString(),
        });
        const b = emojiReact(bo, sealed.uri, alice.actor, sealed.keyId);
        await handled(reacted, bo, b, inboxOf(alice));
        await handled(undone, bo, undo(bo, b, alice.actor), inboxOf(alice));
        await handled(reacted, bo, a, inboxOf(alice));
        expect(await reactionsOf(alice, id, row.id)).toEqual([]);
        // One given after it still counts.
        await handled(
          reacted,
          bo,
          emojiReact(bo, sealed.uri, alice.actor, sealed.keyId, {
            published: new Date(Date.now() + 1_000).toISOString(),
          }),
          inboxOf(alice),
        );
        expect(await reactionsOf(alice, id, row.id)).toHaveLength(1);
      },
      LONG,
    );

    it(
      'keeps a reaction undone when its Undo is handled before it',
      async () => {
        const { alice, id, sealed, row } = await fromBo();
        // Its EmojiReact waits to be tried again; the Undo gets in first.
        const late = emojiReact(bo, sealed.uri, alice.actor, sealed.keyId);
        await handled(undone, bo, undo(bo, late, alice.actor), inboxOf(alice));
        await handled(reacted, bo, late, inboxOf(alice));
        expect(await reactionsOf(alice, id, row.id)).toEqual([]);
        // Another reaction of theirs still counts.
        await handled(
          reacted,
          bo,
          emojiReact(bo, sealed.uri, alice.actor, sealed.keyId),
          inboxOf(alice),
        );
        expect(await reactionsOf(alice, id, row.id)).toHaveLength(1);
      },
      LONG,
    );

    it(
      'keeps the newer of two reactions, and none from someone not in the chat or without a time',
      async () => {
        const { alice, id, sealed, row } = await fromBo();
        const newer = emojiReact(bo, sealed.uri, alice.actor, sealed.keyId);
        await handled(reacted, bo, newer, inboxOf(alice));
        const older = emojiReact(bo, sealed.uri, alice.actor, sealed.keyId, {
          published: new Date(Date.now() - 60_000).toISOString(),
        });
        await handled(reacted, bo, older, inboxOf(alice));
        const [kept] = await reactionsOf(alice, id, row.id);
        expect(kept.ciphertext).toBe(JSON.parse(newer.content).ciphertext);

        const untimed = emojiReact(bo, sealed.uri, alice.actor, sealed.keyId);
        delete (untimed as Partial<typeof untimed>).published;
        await handled(reacted, bo, untimed, inboxOf(alice));
        await handled(
          reacted,
          stranger,
          emojiReact(stranger, sealed.uri, alice.actor, sealed.keyId),
          inboxOf(alice),
        );
        expect(await reactionsOf(alice, id, row.id)).toHaveLength(1);
      },
      LONG,
    );

    it(
      'drops a reaction to a message that is an emoji in the clear, or not the encrypted form',
      async () => {
        const { alice, id, sealed, row } = await fromBo();
        const content = (fields: Record<string, unknown>) =>
          JSON.stringify({
            v: 1,
            keyId: sealed.keyId,
            ciphertext: sealedReaction(),
            ...fields,
          });
        for (const changes of [
          // As a comment's reaction: the emoji in the clear.
          { content: '🔥', mediaType: undefined },
          { content: '🔥' },
          { content: 'not json' },
          { content: content({ v: 2 }) },
          { content: content({ keyId: 'not-a-uuid' }) },
          { content: content({ ciphertext: '🔥' }) },
          { content: content({ ciphertext: toBase64Url(randomBytes(283)) }) },
          { content: content({ ciphertext: toBase64Url(randomBytes(285)) }) },
          { content: content({ ciphertext: undefined }) },
          {
            content: JSON.stringify({ v: 1, keyId: sealed.keyId, emoji: '🔥' }),
          },
          { content: undefined },
        ])
          await handled(
            reacted,
            bo,
            emojiReact(bo, sealed.uri, alice.actor, sealed.keyId, changes),
            inboxOf(alice),
          );
        expect(await reactionsOf(alice, id, row.id)).toEqual([]);
      },
      LONG,
    );
  });
});
