import { randomBytes } from 'node:crypto';
import { toBase64Url } from '@pletyvo/e2ee';
import { DataSource } from 'typeorm';
import { MessageRetentionCleanup } from '../src/conversations/message-retention.cleanup.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  Device,
  type MessageView,
  type Person,
} from './support/e2ee-device.js';

/** A reaction's ciphertext, as the server sees one: 284 bytes it can't read. */
const sealed = (bytes = 284) => toBase64Url(randomBytes(bytes));

interface ReactionView {
  actorUri: string;
  mine: boolean;
  keyId: string;
  ciphertext: string;
  publishedAt: string;
}

describe('Encrypted reactions to messages (e2e)', () => {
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

  /** Two friends, their conversation, and a message from Alice in it. */
  const chat = async () => {
    const [a, b] = [await registerUser(t), await registerUser(t)];
    await befriend(a, b);
    const alice = await Device.setUp(t, a);
    const bob = await Device.setUp(t, b);
    const { id } = await alice.open(name(b));
    const message = await alice.send(id, 'Привіт');
    return { alice, bob, id, message };
  };

  const reaction = (id: string, messageId: string) =>
    `/api/v1/conversations/${id}/messages/${messageId}/reaction`;
  const react = (by: Device, id: string, messageId: string, body: object) =>
    http().put(reaction(id, messageId)).set(by.person.auth).send(body);
  const unreact = (by: Device, id: string, messageId: string) =>
    http().delete(reaction(id, messageId)).set(by.person.auth);
  const reactionsOf = async (by: Device, id: string, messageId: string) =>
    (
      await http()
        .get(`/api/v1/conversations/${id}/messages/${messageId}/reactions`)
        .set(by.person.auth)
        .expect(200)
    ).body.items as ReactionView[];
  const pageRow = async (by: Device, id: string, messageId: string) => {
    const res = await http()
      .get(`/api/v1/conversations/${id}/messages`)
      .set(by.person.auth)
      .expect(200);
    const rows = res.body.items as { id: string; reactions: ReactionView[] }[];
    return rows.find((row) => row.id === messageId)!;
  };

  it('reacts, replaces the reaction and takes it back', async () => {
    const { alice, bob, id, message } = await chat();
    const first = sealed();
    await react(bob, id, message.id, {
      keyId: message.keyId,
      ciphertext: first,
    }).expect(200);
    const second = sealed();
    const res = await react(bob, id, message.id, {
      keyId: message.keyId,
      ciphertext: second,
    }).expect(200);
    expect(res.body.items).toEqual([
      {
        actorUri: expect.stringContaining(`/users/${name(bob.person)}`),
        mine: true,
        keyId: message.keyId,
        ciphertext: second,
        publishedAt: expect.any(String),
      },
    ]);

    const seen = await pageRow(alice, id, message.id);
    expect(seen.reactions).toEqual([
      expect.objectContaining({ mine: false, ciphertext: second }),
    ]);

    const gone = await unreact(bob, id, message.id).expect(200);
    expect(gone.body.items).toEqual([]);
    expect(await reactionsOf(alice, id, message.id)).toEqual([]);
  });

  it('answers a send repeated with its clientId with the reactions the message has', async () => {
    const { alice, bob, id, message } = await chat();
    const ciphertext = sealed();
    await react(bob, id, message.id, {
      keyId: message.keyId,
      ciphertext,
    }).expect(200);
    // Her answer was lost: her device sends the same message again.
    const again = (await alice.send(id, 'Привіт', {
      clientId: message.clientId,
    })) as MessageView & { reactions: ReactionView[] };
    expect(again.id).toBe(message.id);
    expect(again.reactions).toEqual([
      expect.objectContaining({ mine: false, ciphertext }),
    ]);
  });

  it('lets each of the two react once, their own messages too', async () => {
    const { alice, bob, id, message } = await chat();
    const body = { keyId: message.keyId, ciphertext: sealed() };
    await react(alice, id, message.id, body).expect(200);
    await react(bob, id, message.id, body).expect(200);
    const items = await reactionsOf(alice, id, message.id);
    expect(items.map((item) => item.mine)).toEqual(
      expect.arrayContaining([false, true]),
    );
    expect(items).toHaveLength(2);
  });

  it('refuses a ciphertext that is not 284 bytes', async () => {
    const { bob, id, message } = await chat();
    for (const ciphertext of [sealed(283), sealed(285), 'not base64!'])
      await react(bob, id, message.id, { keyId: message.keyId, ciphertext })
        .expect(400)
        .expect((res) => expect(res.body.errorCode).toBe('VALIDATION_FAILED'));
  });

  it('never takes an emoji in the clear, nor junk for a ciphertext or a key', async () => {
    const { bob, id, message } = await chat();
    const keyId = message.keyId;
    for (const body of [
      { emoji: '🔥' },
      { keyId, emoji: '🔥' },
      { keyId, ciphertext: '🔥' },
      { keyId, ciphertext: toBase64Url(new TextEncoder().encode('🔥')) },
      { keyId, ciphertext: Buffer.from(sealed(), 'utf8').toString('base64') },
      { keyId, ciphertext: `${sealed()}=` },
      { keyId, ciphertext: `${sealed()} ` },
      { keyId, ciphertext: '' },
      { keyId, ciphertext: null },
      { keyId, ciphertext: 284 },
      { keyId, ciphertext: [sealed()] },
      { keyId: 'not-a-uuid', ciphertext: sealed() },
      { keyId: null, ciphertext: sealed() },
      { ciphertext: sealed() },
      {},
    ])
      await react(bob, id, message.id, body)
        .expect(400)
        .expect((res) =>
          expect(res.body.errorCode, JSON.stringify(body)).toBe(
            'VALIDATION_FAILED',
          ),
        );
    expect(await reactionsOf(bob, id, message.id)).toEqual([]);
  });

  it('refuses a key the conversation does not have', async () => {
    const { bob, id, message } = await chat();
    const res = await react(bob, id, message.id, {
      keyId: '0193c1a0-0000-7000-8000-00000000abcd',
      ciphertext: sealed(),
    }).expect(422);
    expect(res.body.errorCode).toBe('CHAT_KEY_UNKNOWN');
  });

  it('answers 404 for a message that is not there, or not in this conversation', async () => {
    const { bob, id, message } = await chat();
    const other = await chat();
    await react(bob, id, other.message.id, {
      keyId: message.keyId,
      ciphertext: sealed(),
    }).expect(404);
    const stranger = await Device.setUp(t, await registerUser(t));
    await react(stranger, id, message.id, {
      keyId: message.keyId,
      ciphertext: sealed(),
    }).expect(404);
  });

  it('refuses on a request not yet accepted, and to whoever blocked the other', async () => {
    const [a, b] = [await registerUser(t), await registerUser(t)];
    const alice = await Device.setUp(t, a);
    const bob = await Device.setUp(t, b);
    const { id } = await alice.open(name(b));
    const message = await alice.send(id, 'Можна?');
    const body = { keyId: message.keyId, ciphertext: sealed() };
    for (const by of [alice, bob])
      await react(by, id, message.id, body)
        .expect(403)
        .expect((res) =>
          expect(res.body.errorCode).toBe('MESSAGE_REACTION_REFUSED'),
        );

    const friends = await chat();
    await http()
      .put(`/api/v1/blocks/${name(friends.alice.person)}`)
      .set(friends.bob.person.auth)
      .expect(204);
    await react(friends.bob, friends.id, friends.message.id, {
      keyId: friends.message.keyId,
      ciphertext: sealed(),
    })
      .expect(403)
      .expect((res) =>
        expect(res.body.errorCode).toBe('MESSAGE_REACTION_REFUSED'),
      );
  });

  it('keeps the reaction of someone who was blocked to themselves', async () => {
    const { alice, bob, id, message } = await chat();
    await http()
      .put(`/api/v1/blocks/${name(bob.person)}`)
      .set(alice.person.auth)
      .expect(204);
    const res = await react(bob, id, message.id, {
      keyId: message.keyId,
      ciphertext: sealed(),
    }).expect(200);
    expect(res.body.items).toEqual([expect.objectContaining({ mine: true })]);
    expect(await reactionsOf(alice, id, message.id)).toEqual([]);
    expect((await pageRow(alice, id, message.id)).reactions).toEqual([]);
  });

  it('a deleted message loses its reactions and takes no more', async () => {
    const { alice, bob, id, message } = await chat();
    await react(bob, id, message.id, {
      keyId: message.keyId,
      ciphertext: sealed(),
    }).expect(200);
    await http()
      .delete(`/api/v1/conversations/${id}/messages/${message.id}`)
      .set(alice.person.auth)
      .expect(204);
    expect((await pageRow(bob, id, message.id)).reactions).toEqual([]);
    await react(bob, id, message.id, {
      keyId: message.keyId,
      ciphertext: sealed(),
    }).expect(404);
  });

  it('an expired message takes its reactions with it', async () => {
    const { bob, id, message } = await chat();
    await react(bob, id, message.id, {
      keyId: message.keyId,
      ciphertext: sealed(),
    }).expect(200);
    t.clock.advance(91 * 86_400_000);
    await t.app.get(MessageRetentionCleanup).run();
    const [{ count }] = (await db.query(
      'SELECT count(*)::int AS count FROM message_reactions WHERE message_id = $1',
      [message.id],
    )) as { count: number }[];
    expect(count).toBe(0);
  });

  it('counts no reaction as unread', async () => {
    const { alice, bob, id, message } = await chat();
    await http()
      .post(`/api/v1/conversations/${id}/read`)
      .set(bob.person.auth)
      .send({ upTo: message.id })
      .expect(204);
    await react(bob, id, message.id, {
      keyId: message.keyId,
      ciphertext: sealed(),
    }).expect(200);
    const unread = await http()
      .get('/api/v1/conversations/unread-count')
      .set(alice.person.auth)
      .expect(200);
    expect(unread.body.messages).toBe(0);
  });
});
