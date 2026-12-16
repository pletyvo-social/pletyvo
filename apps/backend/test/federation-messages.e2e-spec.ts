import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import {
  type AccountRecord,
  accountRecordFromJson,
  accountRecordToJson,
  decryptFile,
  fromBase64Url,
  verifyAccountRecord,
} from '@pletyvo/e2ee';
import { ActorsService } from '../src/actors/actors.service.js';
import type { Env } from '../src/config/env.schema.js';
import { ConversationsService } from '../src/conversations/conversations.service.js';
import { E2eeAccounts } from '../src/e2ee/e2ee-accounts.service.js';
import { accountRecordSchema } from '../src/e2ee/e2ee.schemas.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { Device, type MessageView } from './support/e2ee-device.js';
import { befriendRemote, signedGet } from './support/remote-friends.js';
import { RemotePletyvo } from './support/remote-pletyvo.js';
import { RemoteServer } from './support/remote-server.js';

let groups = 0;

/**
 * Encrypted messages between this server and another Pletyvo server, the
 * other one played by `RemotePletyvo`.
 */
describe('Encrypted messages between servers (e2e)', () => {
  let t: TestApp;
  let domain: string;
  /** A friend's server, and one of someone nobody here knows. */
  let remote: RemoteServer;
  let elsewhere: RemoteServer;
  let bo: RemotePletyvo;
  let stranger: RemotePletyvo;

  beforeAll(async () => {
    t = await createTestApp();
    const config: ConfigService<Env, true> = t.app.get(ConfigService);
    domain = config.get('INSTANCE_DOMAIN', { infer: true });
    remote = await RemoteServer.start();
    elsewhere = await RemoteServer.start();
    bo = new RemotePletyvo(remote);
    stranger = new RemotePletyvo(elsewhere);
  });

  afterAll(async () => {
    await t.app.close();
    await Promise.all([remote.stop(), elsewhere.stop()]);
  });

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
  /**
   * The app has the person's key record, as after asking their server for
   * it. They must be known here already (a friend, or someone who asked).
   */
  const recordKnown = async (of: RemotePletyvo) => {
    const actor = await t.app.get(ActorsService).findRemote(of.person.id);
    if (!actor) throw new Error('Nobody here has heard of them');
    await t.app
      .get(E2eeAccounts)
      .storeRemote(
        actor,
        accountRecordSchema.parse(accountRecordToJson(of.record)),
      );
    return actor;
  };
  /** A new person here, a friend of Bo's, and their conversation. */
  const friendOfBo = async () => {
    const alice = await device();
    await befriendRemote(t, alice.person, remote);
    await recordKnown(bo);
    const { id } = await alice.open(bo.person.handle);
    return { alice, id };
  };
  /** The person's record as another server gets it, verified. */
  const recordOf = async (of: Device, as = bo): Promise<AccountRecord> => {
    const res = await as.get(t, `/e2ee/keys/${name(of)}`);
    expect(res.status).toBe(200);
    const record = accountRecordFromJson(res.body);
    expect(verifyAccountRecord(record)).toBe(true);
    return record;
  };
  /** What a message of the person says to Bo, who asks for its key. */
  const readByBo = async (from: Device, message: MessageView) => {
    const key = await bo.get(t, `/e2ee/chat-keys/${message.keyId}`);
    expect(key.status).toBe(200);
    const chatKey = await bo.openKey(key.body, await recordOf(from));
    return bo.read(chatKey, {
      keyId: message.keyId,
      clientId: message.clientId,
      ciphertext: message.ciphertext!,
      sender: from.actor,
    });
  };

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
      const boActor = await recordKnown(bo);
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
      // The stranger asked for her keys once, so the app has heard of them.
      await recordOf(alice, stranger);
      await recordKnown(stranger);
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
});
