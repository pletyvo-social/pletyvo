import { randomUUID } from 'node:crypto';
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
  verifyAccountRecord,
} from '@pletyvo/e2ee';
import { ActorsService } from '../src/actors/actors.service.js';
import type { Env } from '../src/config/env.schema.js';
import { ConversationsService } from '../src/conversations/conversations.service.js';
import { MessageFederation } from '../src/federation/message-federation.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { Device, type MessageView } from './support/e2ee-device.js';
import {
  befriendRemote,
  remoteHandle,
  signedGet,
} from './support/remote-friends.js';
import { RemotePletyvo } from './support/remote-pletyvo.js';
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
  /** A friend's server, and one of someone nobody here knows. */
  let remote: RemoteServer;
  let elsewhere: RemoteServer;
  let bo: RemotePletyvo;
  let stranger: RemotePletyvo;
  /** Every other server a test started. */
  const servers: RemoteServer[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    const config: ConfigService<Env, true> = t.app.get(ConfigService);
    domain = config.get('INSTANCE_DOMAIN', { infer: true });
    base = config.get('INSTANCE_URL', { infer: true });
    remote = await server();
    elsewhere = await server();
    bo = new RemotePletyvo(remote);
    stranger = new RemotePletyvo(elsewhere);
  });

  afterAll(async () => {
    await t.app.close();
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
    const MEDIA_TYPE = 'application/vnd.pletyvo.e2ee-message+json';
    /** A person on another Pletyvo server nobody here has asked anything of. */
    const someoneNew = async () => new RemotePletyvo(await server());
    /** What the app asked that server's `/e2ee/*` addresses, in order. */
    const asks = (of: RemoteServer) =>
      of.gets.filter((get) => get.path.startsWith('/e2ee/'));
    /** The key the app signs with for a person here. */
    const keyOf = (of: Device) => `${of.actor}#main-key`;
    const uriOf = (message: MessageView) =>
      `${base}/e2ee/messages/${message.id}`;
    /** The activity with that id, once an inbox of the server got it. */
    const arrival = async (at: RemoteServer, id: string) => {
      await at.waitFor((activity) => activity.id === id);
      return at.posts.find((post) => post.activity.id === id)!;
    };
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
    const hide = (who: Device) =>
      http()
        .patch('/api/v1/profiles/me/settings')
        .set(who.person.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);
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
        mediaType: MEDIA_TYPE,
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

    it('accepting a request from another server sends an Accept that names its first message', async () => {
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
    });

    it('notices within five minutes that a friend there started over, and writes under their new keys', async () => {
      const cy = await someoneNew();
      const { alice, id } = await friendOf(cy);
      const before = await alice.send(id, 'до');
      await arrival(cy.server, `${uriOf(before)}#create`);

      cy.reset();
      t.clock.advance(6 * 60_000);
      // Her device still goes by the record it has: the server refuses a
      // key wrapped to it, and the device reads the new one.
      const after = await alice.send(id, 'після', { newKey: true });

      expect(alice.warnings).toEqual([{ actor: cy.person.id, keyVersion: 2 }]);
      expect(after.keyId).not.toBe(before.keyId);
      const post = await arrival(cy.server, `${uriOf(after)}#create`);
      expect(
        (await readBy(cy, alice, carried(post.activity).content)).text,
      ).toBe('після');
    });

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

    it('sends nothing more from a person who hid their profile since, except what takes a message back', async () => {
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
});
