import { randomBytes, randomUUID } from 'node:crypto';
import {
  createChatKey,
  envelopeToJson,
  equalBytes,
  toBase64Url,
} from '@pletyvo/e2ee';
import { DataSource } from 'typeorm';
import { ActorsService } from '../src/actors/actors.service.js';
import { ConversationsService } from '../src/conversations/conversations.service.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  Device,
  type MessageView,
  type Person,
} from './support/e2ee-device.js';

describe('Encrypted messages between people of one server (e2e)', () => {
  let t: TestApp;
  let db: DataSource;

  beforeAll(async () => {
    t = await createTestApp();
    db = t.app.get(DataSource);
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();
  const name = (person: Person) => person.account.username;
  const actorOf = async (person: Person) =>
    (await t.app.get(ActorsService).findLocal(name(person)))!;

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

  /** Two friends with encrypted messages on, and their conversation. */
  const pair = async () => {
    const [a, b] = [await registerUser(t), await registerUser(t)];
    await befriend(a, b);
    const alice = await Device.setUp(t, a);
    const bob = await Device.setUp(t, b);
    const { id } = await alice.open(name(b));
    return { alice, bob, id };
  };

  const texts = (rows: Awaited<ReturnType<Device['read']>>) =>
    rows.map((row) => row.payload?.text ?? null);

  const messages = (id: string, by: Device) =>
    http().get(`/api/v1/conversations/${id}/messages`).set(by.person.auth);
  const post = (id: string, by: Device, body: object) =>
    http()
      .post(`/api/v1/conversations/${id}/messages`)
      .set(by.person.auth)
      .send(body);
  const conversations = (by: Device, list?: 'chats' | 'requests') =>
    http()
      .get('/api/v1/conversations')
      .query(list ? { list } : {})
      .set(by.person.auth)
      .expect(200);
  const unread = async (by: Device) =>
    (
      await http()
        .get('/api/v1/conversations/unread-count')
        .set(by.person.auth)
        .expect(200)
    ).body as { messages: number; requests: number };

  it('two friends write to each other, and each reads what the other wrote', async () => {
    const { alice, bob, id } = await pair();

    const sent = await alice.send(id, 'Привіт');
    expect(sent).toMatchObject({
      conversationId: id,
      senderUri: alice.actor,
      mine: true,
      attachments: [],
      deletedAt: null,
    });
    expect(sent.ciphertext).toEqual(expect.any(String));

    const [got] = await bob.read(id);
    expect(got.view).toMatchObject({
      id: sent.id,
      senderUri: alice.actor,
      mine: false,
      ciphertext: sent.ciphertext,
    });
    expect(got.payload).toMatchObject({
      v: 1,
      type: 'text',
      text: 'Привіт',
      attachments: [],
    });

    const answer = await bob.send(id, 'І тобі привіт 👋');
    const read = await alice.read(id);
    expect(texts(read)).toEqual(['І тобі привіт 👋', 'Привіт']);
    expect(read.map((row) => row.view.mine)).toEqual([false, true]);
    expect(read[0].view.senderUri).toBe(bob.actor);

    // Each has the conversation in their chats, with the other person in it.
    const mine = (await conversations(alice)).body;
    expect(mine.nextCursor).toBeNull();
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({
      id,
      with: { username: name(bob.person), url: bob.actor },
      state: 'accepted',
      blockedByMe: false,
      lastMessageId: answer.id,
      unreadCount: 1,
    });
    expect(mine.items[0].lastMessageAt).toBe(answer.createdAt);
    const theirs = (await conversations(bob, 'chats')).body;
    expect(theirs.items[0]).toMatchObject({
      id,
      with: { username: name(alice.person) },
      state: 'accepted',
    });
    expect((await conversations(bob, 'requests')).body.items).toEqual([]);
    // And by its id, as a link to it opens it.
    const one = await http()
      .get(`/api/v1/conversations/${id}`)
      .set(bob.person.auth)
      .expect(200);
    expect(one.body).toEqual(theirs.items[0]);
    // Opening it again answers the same one, whoever asks.
    expect((await bob.open(name(alice.person))).id).toBe(id);
  });

  it('the server stores none of the text and none of the chat key', async () => {
    const { alice, bob, id } = await pair();
    const text = 'Зустрінемось о сьомій біля Золотих воріт';
    await alice.send(id, text);
    await bob.send(id, text);
    const [{ chatKey }] = await alice.chatKeysOf(id);

    const rows = await db.query<{ row: string }[]>(
      `SELECT m::text AS row FROM messages m WHERE conversation_id = $1
       UNION ALL
       SELECT k::text FROM conversation_keys k WHERE conversation_id = $1`,
      [id],
    );
    expect(rows).toHaveLength(3);
    const stored = Buffer.from(rows.map(({ row }) => row).join('\n'));
    const forms = (bytes: Uint8Array) => {
      const buffer = Buffer.from(bytes);
      // As the columns print them: bytea as hex, and the text encodings.
      return [
        buffer.toString('hex'),
        buffer.toString('base64url'),
        buffer.toString('base64'),
        buffer.toString('latin1'),
      ];
    };
    // What the check looks for is findable when it is there.
    const [{ ciphertext }] = (await messages(id, alice).expect(200)).body
      .items as MessageView[];
    expect(
      stored.includes(Buffer.from(ciphertext!, 'base64url').toString('hex')),
    ).toBe(true);
    for (const secret of [Buffer.from(text), Buffer.from('Золотих'), chatKey])
      for (const form of forms(secret))
        expect(stored.includes(form)).toBe(false);
    expect(stored.includes(text)).toBe(false);
  });

  describe('a long chat', () => {
    let alice: Device;
    let bob: Device;
    let id: string;
    const sent: string[] = [];
    const said = (n: number) => `повідомлення ${n}`;

    beforeAll(async () => {
      ({ alice, bob, id } = await pair());
      for (let n = 0; n < 120; n++)
        sent.push((await (n % 3 ? alice : bob).send(id, said(n))).id);
    });

    it('loads in pages, newest first, and forward from a message', async () => {
      const page = async (query: object) =>
        (await messages(id, bob).query(query).expect(200)).body as {
          items: MessageView[];
          hasMore: boolean;
        };
      const first = await page({});
      const second = await page({ before: first.items.at(-1)!.id });
      const third = await page({ before: second.items.at(-1)!.id });

      expect(
        [first, second, third].map(({ items, hasMore }) => [
          items.length,
          hasMore,
        ]),
      ).toEqual([
        [50, true],
        [50, true],
        [20, false],
      ]);
      expect(
        [...first.items, ...second.items, ...third.items].map((row) => row.id),
      ).toEqual([...sent].reverse());

      const forward = await page({ after: sent[0], limit: 100 });
      expect(forward.items.map((row) => row.id)).toEqual(sent.slice(1, 101));
      expect(forward.hasMore).toBe(true);
      const rest = await page({ after: sent[100], limit: 100 });
      expect(rest.items.map((row) => row.id)).toEqual(sent.slice(101));
      expect(rest.hasMore).toBe(false);
    });

    it('a new device with only the recovery key reads all of it', async () => {
      const recovered = await Device.recover(
        t,
        alice.person,
        alice.recoveryKeyText,
      );
      const newest = await recovered.read(id, { limit: 100 });
      const older = await recovered.read(id, {
        limit: 100,
        before: newest.at(-1)!.view.id,
      });
      const all = [...newest, ...older].reverse();

      expect(texts(all)).toEqual(sent.map((_, n) => said(n)));
      expect(all.map((row) => row.view.mine)).toEqual(
        sent.map((_, n) => n % 3 !== 0),
      );
    });
  });

  describe('key records and trust marks', () => {
    it('a record is a first contact once, then trusted on every device of the person', async () => {
      const alice = await Device.setUp(t, await registerUser(t));
      const bob = await Device.setUp(t, await registerUser(t));
      const handle = name(bob.person);

      const first = await alice.recordOf(handle);
      expect(first.standing).toBe('first_contact');
      expect(first.record).toMatchObject({ actor: bob.actor, keyVersion: 1 });
      expect(equalBytes(first.record.signingKey, bob.record.signingKey)).toBe(
        true,
      );
      expect((await alice.recordOf(handle)).standing).toBe('trusted');
      const recovered = await Device.recover(
        t,
        alice.person,
        alice.recoveryKeyText,
      );
      expect((await recovered.recordOf(handle)).standing).toBe('trusted');

      // New keys for Bob: every device of Alice's sees that they changed.
      await bob.reset();
      const changed = await alice.recordOf(handle);
      expect(changed.standing).toBe('changed');
      expect(changed.record.keyVersion).toBe(2);
      expect((await recovered.recordOf(handle)).standing).toBe('changed');
      // Until she accepts them.
      await alice.trust(handle, changed.record);
      expect((await recovered.recordOf(handle)).standing).toBe('trusted');
    });

    it('a mark the server made up is not the person`s own', async () => {
      const alice = await Device.setUp(t, await registerUser(t));
      const bob = await Device.setUp(t, await registerUser(t));
      const handle = name(bob.person);
      await alice.recordOf(handle);
      const trust = (body: object) =>
        http()
          .put(`/api/v1/e2ee/trust/${handle}`)
          .set(alice.person.auth)
          .send(body);

      // In place of her real mark, as a server that lies would put it.
      await trust({
        keyVersion: 1,
        mark: toBase64Url(randomBytes(32)),
      }).expect(204);

      expect((await alice.recordOf(handle)).standing).toBe('changed');
      // A mark is about a record the server has.
      const none = await trust({
        keyVersion: 2,
        mark: toBase64Url(randomBytes(32)),
      }).expect(404);
      expect(none.body.errorCode).toBe('E2EE_NOT_AVAILABLE');
      await trust({ keyVersion: 1, mark: toBase64Url(randomBytes(31)) }).expect(
        400,
      );
    });

    it('answers no record for someone without one, who is nobody, or who blocked the caller', async () => {
      const alice = await Device.setUp(t, await registerUser(t));
      const bob = await Device.setUp(t, await registerUser(t));
      const plain = await registerUser(t);
      const keys = (handle: string) =>
        http().get(`/api/v1/e2ee/keys/${handle}`).set(alice.person.auth);

      const none = await keys(name(plain)).expect(404);
      expect(none.body.errorCode).toBe('E2EE_NOT_AVAILABLE');
      const nobody = await keys('nobody_by_this_name').expect(404);
      expect(nobody.body.errorCode).toBe('PROFILE_NOT_FOUND');
      const own = await keys(name(alice.person)).expect(422);
      expect(own.body.errorCode).toBe('CONVERSATION_WITH_SELF');
      await http()
        .get(`/api/v1/e2ee/keys/${name(bob.person)}`)
        .expect(401);

      await keys(name(bob.person)).expect(200);
      await http()
        .put(`/api/v1/blocks/${name(alice.person)}`)
        .set(bob.person.auth)
        .expect(204);
      // As if he had never turned messages on.
      const blocked = await keys(name(bob.person)).expect(404);
      expect(blocked.body).toMatchObject(none.body);
    });
  });

  it('when the other person starts over with new keys, sending goes on under a new chat key', async () => {
    const { alice, bob, id } = await pair();
    await alice.send(id, 'до');
    await bob.send(id, 'теж до');
    const recovered = await Device.recover(
      t,
      alice.person,
      alice.recoveryKeyText,
    );
    const old = bob.record;

    await bob.reset();

    // A chat key for the keys Bob had is refused.
    const stale = await createChatKey({
      creator: { actor: alice.actor, keyVersion: 1, keys: alice.keys },
      members: [alice.record, old],
    });
    const refused = await http()
      .post(`/api/v1/conversations/${id}/keys`)
      .set(alice.person.auth)
      .send({ envelope: envelopeToJson(stale.envelope) })
      .expect(409);
    expect(refused.body.errorCode).toBe('E2EE_KEY_VERSION_STALE');

    // Alice's device still goes by his old record. It is told, reads the
    // new one, warns, and sends under a key for it.
    const after = await alice.send(id, 'після');
    expect(alice.warnings).toEqual([{ actor: bob.actor, keyVersion: 2 }]);
    expect(texts(await bob.read(id))).toEqual(['після', null, null]);
    const answer = await bob.send(id, 'бачу');
    expect(answer.keyId).toBe(after.keyId);

    // Who didn't start over still reads everything, on any device.
    expect(texts(await alice.read(id))).toEqual([
      'бачу',
      'після',
      'теж до',
      'до',
    ]);
    expect(texts(await recovered.read(id))).toEqual([
      'бачу',
      'після',
      'теж до',
      'до',
    ]);
  });

  it('two chat keys made at the same moment: both stay, and both people then send with the same one', async () => {
    const { alice, bob, id } = await pair();

    const first = await alice.send(id, 'перше', { newKey: true });
    const second = await bob.send(id, 'друге', { newKey: true });
    expect(second.keyId).not.toBe(first.keyId);
    const keys = await http()
      .get(`/api/v1/conversations/${id}/keys`)
      .set(bob.person.auth)
      .expect(200);
    expect(keys.body.items).toHaveLength(2);
    expect(keys.body.missingKeyIds).toEqual([]);
    expect(
      keys.body.items.map(
        (item: { creatorRecord: { actor: string } }) =>
          item.creatorRecord.actor,
      ),
    ).toEqual([alice.actor, bob.actor]);

    const third = await alice.send(id, 'третє');
    const fourth = await bob.send(id, 'четверте');
    expect(third.keyId).toBe(fourth.keyId);
    expect([first.keyId, second.keyId]).toContain(third.keyId);
    for (const device of [alice, bob])
      expect(texts(await device.read(id))).toEqual([
        'четверте',
        'третє',
        'друге',
        'перше',
      ]);

    // The same envelope again answers the stored one.
    const [stored] = keys.body.items;
    const again = await http()
      .post(`/api/v1/conversations/${id}/keys`)
      .set(alice.person.auth)
      .send({ envelope: stored.envelope })
      .expect(200);
    expect(again.body).toEqual(stored);
  });

  it('a send repeated with the same client id stores one message', async () => {
    const { alice, bob, id } = await pair();
    const body = await alice.seal(id, 'раз');

    const first = await post(id, alice, body).expect(201);
    const second = await post(id, alice, body).expect(200);
    const other = await alice.seal(id, 'зовсім інше', {
      clientId: body.clientId,
    });
    const third = await post(id, alice, other).expect(200);

    expect(second.body).toEqual(first.body);
    expect(third.body).toEqual(first.body);
    expect(first.body.ciphertext).toBe(body.ciphertext);
    expect(texts(await bob.read(id))).toEqual(['раз']);
  });

  it('only its sender deletes a message, for both people', async () => {
    const { alice, bob, id } = await pair();
    const kept = await alice.send(id, 'лишається');
    const sent = await alice.send(id, 'зайве');
    const remove = (by: Device, messageId: string) =>
      http()
        .delete(`/api/v1/conversations/${id}/messages/${messageId}`)
        .set(by.person.auth);

    const refused = await remove(bob, sent.id).expect(404);
    expect(refused.body.errorCode).toBe('MESSAGE_NOT_FOUND');
    await remove(alice, sent.id).expect(204);
    await remove(alice, sent.id).expect(204);
    await remove(alice, randomUUID()).expect(404);

    for (const device of [alice, bob]) {
      const rows = await device.read(id);
      expect(rows.map((row) => row.view.id)).toEqual([sent.id, kept.id]);
      expect(rows[0].view.ciphertext).toBeNull();
      expect(rows[0].view.deletedAt).toEqual(expect.any(String));
      expect(texts(rows)).toEqual([null, 'лишається']);
    }
  });

  it('counts what is unread until it is marked read', async () => {
    const { alice, bob, id } = await pair();
    await alice.send(id, 'один');
    const second = await alice.send(id, 'два');
    const unreadIn = async (by: Device) =>
      (await conversations(by)).body.items[0].unreadCount as number;

    expect(await unread(bob)).toEqual({ messages: 2, requests: 0 });
    expect(await unreadIn(bob)).toBe(2);
    expect(await unread(alice)).toEqual({ messages: 0, requests: 0 });

    const read = (by: Device, upTo: string) =>
      http()
        .post(`/api/v1/conversations/${id}/read`)
        .set(by.person.auth)
        .send({ upTo });
    await read(bob, second.id).expect(204);

    expect(await unread(bob)).toEqual({ messages: 0, requests: 0 });
    expect(await unreadIn(bob)).toBe(0);
    const unknown = await read(bob, randomUUID()).expect(404);
    expect(unknown.body.errorCode).toBe('MESSAGE_NOT_FOUND');
    await read(bob, 'not-an-id').expect(400);
  });

  describe('refusals', () => {
    let alice: Device;
    let bob: Device;
    let id: string;
    let sent: MessageView;

    beforeAll(async () => {
      ({ alice, bob, id } = await pair());
      sent = await alice.send(id, 'привіт');
    });

    it('someone outside a conversation is answered as if it didn`t exist', async () => {
      const carol = await Device.setUp(t, await registerUser(t));
      const body = await alice.seal(id, 'ще');
      const [{ envelope }] = (
        await http()
          .get(`/api/v1/conversations/${id}/keys`)
          .set(alice.person.auth)
          .expect(200)
      ).body.items;
      const at = `/api/v1/conversations/${id}`;
      const as = <T extends { set(headers: object): T }>(request: T) =>
        request.set(carol.person.auth);

      for (const refused of [
        await as(http().get(at)),
        await as(http().get(`${at}/keys`)),
        await as(http().post(`${at}/keys`)).send({ envelope }),
        await as(http().get(`${at}/messages`)),
        await as(http().post(`${at}/messages`)).send(body),
        await as(http().delete(`${at}/messages/${sent.id}`)),
        await as(http().post(`${at}/read`)).send({ upTo: sent.id }),
      ]) {
        expect(refused.status).toBe(404);
        expect(refused.body.errorCode).toBe('CONVERSATION_NOT_FOUND');
      }
      await http().get(`${at}/messages`).expect(401);
    });

    it('takes ciphertext of the padded sizes only, under a key the conversation has', async () => {
      const body = await alice.seal(id, 'ще');
      const sized = (bytes: number) => ({
        ...body,
        clientId: randomUUID(),
        ciphertext: toBase64Url(randomBytes(bytes)),
      });

      for (const bytes of [300, 32769, 0]) {
        const refused = await post(id, alice, sized(bytes)).expect(400);
        expect(refused.body.errorCode).toBe('VALIDATION_FAILED');
      }
      await post(id, alice, { ...body, attachmentIds: undefined }).expect(201);
      await post(id, alice, {
        ...sized(284),
        attachmentIds: Array.from({ length: 11 }, () => randomUUID()),
      }).expect(400);
      await post(id, alice, { ...sized(284), more: true }).expect(400);

      const unknown = await post(id, alice, {
        ...sized(284),
        keyId: randomUUID(),
      }).expect(422);
      expect(unknown.body.errorCode).toBe('CHAT_KEY_UNKNOWN');
      await messages(id, alice)
        .query({ before: sent.id, after: sent.id })
        .expect(400);
      await messages(id, alice).query({ limit: 101 }).expect(400);
    });

    it('takes a chat key envelope only of its size, for the conversation`s two people', async () => {
      const carol = await Device.setUp(t, await registerUser(t));
      const keys = (envelope: object) =>
        http()
          .post(`/api/v1/conversations/${id}/keys`)
          .set(alice.person.auth)
          .send({ envelope });
      const holder = { actor: alice.actor, keyVersion: 1, keys: alice.keys };
      const valid = envelopeToJson(
        (
          await createChatKey({
            creator: holder,
            members: [alice.record, bob.record],
          })
        ).envelope,
      );

      // 17 KiB of signature.
      const large = await keys({
        ...valid,
        signature: toBase64Url(randomBytes(17 * 1024)),
      }).expect(400);
      expect(large.body.errorCode).toBe('VALIDATION_FAILED');
      await keys({ ...valid, more: 'x'.repeat(100) }).expect(400);

      const forOthers = await createChatKey({
        creator: holder,
        members: [alice.record, carol.record],
      });
      const refused = await keys(envelopeToJson(forOthers.envelope)).expect(
        422,
      );
      expect(refused.body.errorCode).toBe('CHAT_KEY_INVALID');
      await keys(valid).expect(201);
    });

    it('needs both people to have turned messages on', async () => {
      const plain = await registerUser(t);
      const open = (by: Person, handle: string) =>
        http().post('/api/v1/conversations').set(by.auth).send({ handle });

      // Nobody to write to yet.
      const notYet = await open(alice.person, name(plain)).expect(404);
      expect(notYet.body.errorCode).toBe('E2EE_NOT_AVAILABLE');
      const setUpFirst = await open(plain, name(alice.person)).expect(409);
      expect(setUpFirst.body.errorCode).toBe('E2EE_SETUP_REQUIRED');
      const self = await open(alice.person, name(alice.person)).expect(422);
      expect(self.body.errorCode).toBe('CONVERSATION_WITH_SELF');
      const nobody = await open(alice.person, 'nobody_by_this_name').expect(
        404,
      );
      expect(nobody.body.errorCode).toBe('PROFILE_NOT_FOUND');
      await open(alice.person, '').expect(400);

      // In a conversation that is there all the same, nothing is sent.
      const { conversation } = await t.app
        .get(ConversationsService)
        .open(await actorOf(plain), await actorOf(alice.person));
      const body = await alice.seal(id, 'ще');
      const refused = await http()
        .post(`/api/v1/conversations/${conversation.id}/messages`)
        .set(plain.auth)
        .send(body)
        .expect(409);
      expect(refused.body.errorCode).toBe('E2EE_SETUP_REQUIRED');
    });
  });

  describe('retention', () => {
    const conversation = async (id: string, by: Device) =>
      (
        await http()
          .get(`/api/v1/conversations/${id}`)
          .set(by.person.auth)
          .expect(200)
      ).body as { messageRetention: string; state: string };

    /** A message from `by` that sets the chat's retention to `retention`. */
    const change = async (
      id: string,
      by: Device,
      retention: string,
      status: number,
    ) =>
      post(id, by, { ...(await by.seal(id, 'notice')), retention }).expect(
        status,
      );

    it('a new chat keeps messages for the server’s default', async () => {
      const { alice, id } = await pair();
      expect((await conversation(id, alice)).messageRetention).toBe('90d');
      const sent = await alice.send(id, 'Привіт');
      expect(sent.retention).toBeNull();
      expect(sent.expiresAt).toEqual(expect.any(String));
    });

    it('a message changes it for both, and what follows expires by it', async () => {
      const { alice, bob, id } = await pair();
      const res = await change(id, alice, '7d', 201);
      expect(res.body).toMatchObject({ retention: '7d' });
      const sentAt = Date.parse(res.body.createdAt as string);
      const expiresAt = Date.parse(res.body.expiresAt as string);
      expect(expiresAt - sentAt).toBeGreaterThan(7 * 86_400_000 - 60_000);
      expect(expiresAt - sentAt).toBeLessThan(7 * 86_400_000 + 60_000);
      expect((await conversation(id, bob)).messageRetention).toBe('7d');
      const [got] = await bob.read(id);
      expect(got.view).toMatchObject({ id: res.body.id, retention: '7d' });
    });

    it('0 turns deleting off', async () => {
      const { alice, id } = await pair();
      await change(id, alice, '0', 201);
      expect((await conversation(id, alice)).messageRetention).toBe('0');
      expect((await alice.send(id, 'kept')).expiresAt).toBeNull();
    });

    it('refuses a value it can’t keep', async () => {
      const { alice, id } = await pair();
      const res = await change(id, alice, '5m', 400);
      expect(res.body.errorCode).toBe('VALIDATION_FAILED');
    });

    it('refuses a change in the user’s own request that waits', async () => {
      const alice = await Device.setUp(t, await registerUser(t));
      const carol = await Device.setUp(t, await registerUser(t));
      const { id } = await alice.open(name(carol.person));
      const res = await change(id, alice, '7d', 403);
      expect(res.body.errorCode).toBe('CHAT_RETENTION_REQUEST');
    });
  });
});
