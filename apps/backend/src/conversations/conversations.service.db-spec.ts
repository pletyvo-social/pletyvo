import { randomBytes, randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Outbox } from '@nestjs/outbox';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import { DataSource, In } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { AppModule } from '../app.module.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import { newId } from '../common/ids.js';
import type { Env } from '../config/env.schema.js';
import { E2eeAccount } from '../e2ee/e2ee-account.entity.js';
import { FILE_MAGIC_HEX } from '../e2ee/e2ee-sizes.js';
import { type EnvelopeInput, envelopeSchema } from '../e2ee/e2ee.schemas.js';
import { MESSAGE_TOPICS } from '../federation/federation-outbox.js';
import { FollowsService } from '../follows/follows.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { OpaqueFiles } from '../media/opaque-files.js';
import { Block } from './block.entity.js';
import { Conversation } from './conversation.entity.js';
import { ConversationParticipant } from './conversation-participant.entity.js';
import { MESSAGE_EVENTS } from './conversation.events.js';
import { ConversationsService, lockPair } from './conversations.service.js';
import { MessageAttachment } from './message-attachment.entity.js';
import { MessageRetentionCleanup } from './message-retention.cleanup.js';
import { Message } from './message.entity.js';

describe('ConversationsService (database)', () => {
  let app: INestApplication;
  let conversations: ConversationsService;
  let actors: ActorsService;
  let follows: FollowsService;
  let db: DataSource;
  const emitted: { name: string; payload: Record<string, unknown> }[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    conversations = app.get(ConversationsService);
    actors = app.get(ActorsService);
    follows = app.get(FollowsService);
    db = app.get(DataSource);
    app.get(EventEmitter2).onAny((name, payload) => {
      emitted.push({
        name: String(name),
        payload: payload as Record<string, unknown>,
      });
    });
  });

  afterAll(async () => {
    await app.close();
  });

  /** A key record of the right sizes: the server never looks inside one. */
  const giveKeys = async (actor: Actor, keyVersion = 1): Promise<void> => {
    await db
      .getRepository(E2eeAccount)
      .update({ actorId: actor.id }, { current: false });
    await db.getRepository(E2eeAccount).insert({
      actorId: actor.id,
      keyVersion,
      signingKey: randomBytes(1984),
      encryptionKey: randomBytes(1216),
      signature: randomBytes(3373),
      current: true,
      recoverySalt: null,
      recoveryBundle: null,
      fetchedAt: actor.domain === null ? null : new Date(),
    });
  };

  let people = 0;
  /** A local person, with messages turned on unless `keys` is false. */
  const person = async (keys = true): Promise<Actor> => {
    people += 1;
    const actor = await actors.createLocal({
      type: 'person',
      name: `c_${process.pid}_${people}`.slice(0, 30),
    });
    if (keys) await giveKeys(actor);
    return actor;
  };

  /** A person on another Pletyvo server, with a key record fetched from it. */
  const remotePerson = async (): Promise<Actor> => {
    people += 1;
    const uri = `https://remote.example/users/r${people}`;
    const actor = await actors.upsertRemote({
      type: 'person',
      uri,
      username: `r${people}`,
      domain: 'remote.example',
      inboxUrl: `${uri}/inbox`,
      sharedInboxUrl: 'https://remote.example/inbox',
      displayName: null,
      summary: null,
      iconUrl: null,
      imageUrl: null,
      publicKeyPem: null,
    });
    await giveKeys(actor);
    return actor;
  };

  const befriend = (a: Actor, b: Actor) =>
    db.transaction(async (manager) => {
      await follows.lock(manager, a.id, b.id);
      await follows.befriend(manager, a.id, b.id);
    });

  const block = (blocker: Actor, blocked: Actor) =>
    db.getRepository(Block).insert({
      id: newId(),
      blockerActorId: blocker.id,
      blockedActorId: blocked.id,
    });

  const text = (bytes: number) => randomBytes(bytes).toString('base64url');

  /** An envelope of the right shape; its bytes are random. */
  const envelope = (
    creator: Actor,
    other: Actor,
    {
      keyId = randomUUID(),
      versions = {},
    }: { keyId?: string; versions?: Record<string, number> } = {},
  ): EnvelopeInput =>
    envelopeSchema.parse({
      v: 1,
      keyId,
      creator: creator.uri,
      creatorKeyVersion: versions[creator.id] ?? 1,
      createdAt: new Date().toISOString(),
      wraps: [creator, other]
        .sort((a, b) => (a.uri < b.uri ? -1 : 1))
        .map((member) => ({
          member: member.uri,
          keyVersion: versions[member.id] ?? 1,
          kem: text(1120),
          wrapped: text(60),
        })),
      signature: text(3373),
    });

  /** A conversation `a` opened with `b`, with one chat key made by `a`. */
  const chat = async (a: Actor, b: Actor) => {
    const { conversation } = await conversations.open(a, b);
    const { key } = await conversations.addKey(
      conversation.id,
      a,
      envelope(a, b),
    );
    return { id: conversation.id, keyId: key.id };
  };

  const ciphertext = () => randomBytes(256 + 28);

  const say = (
    conversationId: string,
    sender: Actor,
    keyId: string,
    more: {
      clientId?: string;
      attachmentIds?: string[];
      retentionMinutes?: number;
    } = {},
  ) =>
    conversations.send(conversationId, sender, {
      clientId: randomUUID(),
      keyId,
      ciphertext: ciphertext(),
      attachmentIds: [],
      ...more,
    });

  /** A message as another server delivers it for `recipient`. */
  const deliver = (
    recipient: Actor,
    sender: Actor,
    more: {
      uri?: string;
      keyId?: string;
      attachments?: { id: string; size: number }[];
      retentionMinutes?: number;
      chatRetention?: { minutes: number; chosenAt: Date };
    } = {},
  ) =>
    conversations.receive({
      recipient,
      sender,
      uri: `https://remote.example/e2ee/messages/${newId()}`,
      clientId: randomUUID(),
      keyId: randomUUID(),
      ciphertext: ciphertext(),
      attachments: [],
      ...more,
    });

  const codeOf = async (run: Promise<unknown>): Promise<string | null> => {
    try {
      await run;
      return null;
    } catch (error) {
      if (error instanceof AppException)
        return `${error.getStatus()} ${error.errorCode}`;
      throw error;
    }
  };

  const participant = (conversationId: string, actor: Actor) =>
    db
      .getRepository(ConversationParticipant)
      .findOneByOrFail({ conversationId, actorId: actor.id });

  /** What was emitted since `from`, by name. */
  const events = (from: number, name: string) =>
    emitted
      .slice(from)
      .filter((event) => event.name === name)
      .map((event) => event.payload);

  describe('open', () => {
    it('makes one conversation for two people, whichever of them asks', async () => {
      const a = await person();
      const b = await person();

      const first = await conversations.open(a, b);
      const second = await conversations.open(b, a);

      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
      expect(second.conversation.id).toBe(first.conversation.id);
      expect(first.conversation).toMatchObject({
        openedByActorId: a.id,
        acceptedAt: null,
        declinedAt: null,
      });
      const rows = await db
        .getRepository(ConversationParticipant)
        .findBy({ conversationId: first.conversation.id });
      expect(rows.map((row) => row.actorId).sort()).toEqual(
        [a.id, b.id].sort(),
      );
      expect((await conversations.between(b.id, a.id))?.id).toBe(
        first.conversation.id,
      );
      expect(await conversations.between(a.id, (await person()).id)).toBeNull();
    });

    it('makes one when both ask at the same moment', async () => {
      const a = await person();
      const b = await person();
      const [one, two] = await Promise.all([
        conversations.open(a, b),
        conversations.open(b, a),
      ]);
      expect(one.conversation.id).toBe(two.conversation.id);
      // One of them made it.
      expect([one, two].filter((opened) => opened.created)).toHaveLength(1);
    });

    it('is accepted from the start between friends, a request otherwise', async () => {
      const a = await person();
      const friend = await person();
      const stranger = await person();
      await befriend(a, friend);

      const accepted = await conversations.open(a, friend);
      expect(accepted.conversation.acceptedAt).toBeInstanceOf(Date);
      const request = await conversations.open(a, stranger);
      expect(request.conversation.acceptedAt).toBeNull();
    });

    it('keeps a row of its own for each person of this server only', async () => {
      const a = await person();
      const elsewhere = await remotePerson();
      const { conversation } = await conversations.open(a, elsewhere);
      const rows = await db
        .getRepository(ConversationParticipant)
        .findBy({ conversationId: conversation.id });
      expect(rows.map((row) => row.actorId)).toEqual([a.id]);
    });

    it('refuses a conversation with oneself', async () => {
      const a = await person();
      expect(await codeOf(conversations.open(a, a))).toBe(
        '422 CONVERSATION_WITH_SELF',
      );
    });
  });

  describe('find', () => {
    it('answers the conversation, the other person and the viewer`s own row', async () => {
      const a = await person();
      const b = await person();
      const outsider = await person();
      const { conversation } = await conversations.open(a, b);

      const found = await conversations.find(conversation.id, b.id);
      expect(found.conversation.id).toBe(conversation.id);
      expect(found.other.id).toBe(a.id);
      expect(found.participant.actorId).toBe(b.id);

      expect(
        await codeOf(conversations.find(conversation.id, outsider.id)),
      ).toBe('404 CONVERSATION_NOT_FOUND');
      expect(await codeOf(conversations.find(newId(), a.id))).toBe(
        '404 CONVERSATION_NOT_FOUND',
      );
    });
  });

  describe('chat keys', () => {
    it('keeps an envelope as it came, once', async () => {
      const a = await person();
      const b = await person();
      const { conversation } = await conversations.open(a, b);
      const sent = envelope(a, b);

      const first = await conversations.addKey(conversation.id, a, sent);
      expect(first.created).toBe(true);
      expect(first.key).toMatchObject({
        id: sent.keyId,
        conversationId: conversation.id,
        creatorActorId: a.id,
        creatorKeyVersion: 1,
      });
      expect(first.key.envelope).toEqual(sent);

      // The same key id again: the stored one, whatever was sent with it.
      const again = await conversations.addKey(
        conversation.id,
        a,
        envelope(a, b, { keyId: sent.keyId }),
      );
      expect(again.created).toBe(false);
      expect(again.key.envelope).toEqual(sent);

      await conversations.addKey(conversation.id, b, envelope(b, a));
      const keys = await conversations.keys(conversation.id);
      expect(keys.map((key) => key.creatorActorId)).toEqual([a.id, b.id]);
    });

    it('refuses an envelope that is not the caller`s for these two people', async () => {
      const a = await person();
      const b = await person();
      const c = await person();
      const { conversation } = await conversations.open(a, b);
      const invalid = '422 CHAT_KEY_INVALID';

      // Someone else's name on it.
      expect(
        await codeOf(conversations.addKey(conversation.id, a, envelope(b, a))),
      ).toBe(invalid);
      // Wrapped to someone outside the conversation.
      expect(
        await codeOf(conversations.addKey(conversation.id, a, envelope(a, c))),
      ).toBe(invalid);
      // Under a key version the creator never had.
      expect(
        await codeOf(
          conversations.addKey(
            conversation.id,
            a,
            envelope(a, b, { versions: { [a.id]: 2 } }),
          ),
        ),
      ).toBe(invalid);
      // A key id another conversation has.
      const other = await chat(a, c);
      expect(
        await codeOf(
          conversations.addKey(
            conversation.id,
            a,
            envelope(a, b, { keyId: other.keyId }),
          ),
        ),
      ).toBe(invalid);
      // Someone who is not in the conversation.
      expect(
        await codeOf(conversations.addKey(conversation.id, c, envelope(c, a))),
      ).toBe('404 CONVERSATION_NOT_FOUND');
      expect(await conversations.keys(conversation.id)).toEqual([]);
    });

    it('refuses a key wrapped to a key version a member no longer has', async () => {
      const a = await person();
      const b = await person();
      const { conversation } = await conversations.open(a, b);
      // The other person started over with new keys.
      await giveKeys(b, 2);

      expect(
        await codeOf(conversations.addKey(conversation.id, a, envelope(a, b))),
      ).toBe('409 E2EE_KEY_VERSION_STALE');
      const fresh = await conversations.addKey(
        conversation.id,
        a,
        envelope(a, b, { versions: { [b.id]: 2 } }),
      );
      expect(fresh.created).toBe(true);
    });

    it('tells a creator whose own keys were replaced elsewhere that they are stale', async () => {
      const a = await person();
      const b = await person();
      const { conversation } = await conversations.open(a, b);
      // a started over on another device; this one still has version 1.
      await giveKeys(a, 2);

      expect(
        await codeOf(conversations.addKey(conversation.id, a, envelope(a, b))),
      ).toBe('409 E2EE_KEY_VERSION_STALE');
    });

    it('needs the creator to have turned messages on', async () => {
      const a = await person(false);
      const b = await person();
      const { conversation } = await conversations.open(a, b);
      expect(
        await codeOf(conversations.addKey(conversation.id, a, envelope(a, b))),
      ).toBe('409 E2EE_SETUP_REQUIRED');
    });
  });

  describe('send', () => {
    it('stores a row the other person sees, under an address of its own', async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const sent = ciphertext();

      const { message, created } = await conversations.send(id, a, {
        clientId: randomUUID(),
        keyId,
        ciphertext: sent,
        attachmentIds: [],
      });

      expect(created).toBe(true);
      expect(message).toMatchObject({
        conversationId: id,
        senderActorId: a.id,
        keyId,
        undelivered: false,
        deletedAt: null,
        uri: app.get(InstanceUrls).message(message.id),
      });
      expect(message.ciphertext).toEqual(sent);
      expect((await participant(id, a)).lastMessageId).toBe(message.id);
      expect((await participant(id, b)).lastMessageId).toBe(message.id);
      expect((await conversations.byUri(message.uri))?.id).toBe(message.id);
    });

    it('a client id sent again answers the first row and stores nothing', async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const clientId = randomUUID();

      const first = await say(id, a, keyId, { clientId });
      const second = await say(id, a, keyId, { clientId });
      // The other person's later message, so the repeat is not the newest.
      await say(id, b, keyId);
      const third = await say(id, a, keyId, { clientId });

      expect([first.created, second.created, third.created]).toEqual([
        true,
        false,
        false,
      ]);
      expect(second.message.id).toBe(first.message.id);
      expect(third.message.ciphertext).toEqual(first.message.ciphertext);
      expect(
        await db.getRepository(Message).countBy({ conversationId: id }),
      ).toBe(2);
      // The same client id from the other person is their own message.
      const theirs = await say(id, b, keyId, { clientId });
      expect(theirs.created).toBe(true);
    });

    it('refuses a key that is not this conversation`s, and a sender without keys', async () => {
      const a = await person();
      const b = await person();
      const c = await person(false);
      const first = await chat(a, b);
      const { conversation } = await conversations.open(c, a);

      expect(await codeOf(say(first.id, a, randomUUID()))).toBe(
        '422 CHAT_KEY_UNKNOWN',
      );
      // A real key, of another conversation.
      const other = await chat(a, await person());
      expect(await codeOf(say(first.id, a, other.keyId))).toBe(
        '422 CHAT_KEY_UNKNOWN',
      );
      expect(await codeOf(say(conversation.id, c, first.keyId))).toBe(
        '409 E2EE_SETUP_REQUIRED',
      );
      expect(await codeOf(say(first.id, c, first.keyId))).toBe(
        '404 CONVERSATION_NOT_FOUND',
      );
    });

    it('refuses a chat key for keys either person has replaced, so its device makes a new one', async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const before = await say(id, a, keyId);
      // The other person started over with new keys.
      await giveKeys(b, 2);

      const stale = '409 E2EE_KEY_VERSION_STALE';
      expect(await codeOf(say(id, a, keyId))).toBe(stale);
      expect(await codeOf(say(id, b, keyId))).toBe(stale);
      // What was sent before is answered as it was.
      const again = await say(id, a, keyId, {
        clientId: before.message.clientId,
      });
      expect(again).toMatchObject({ created: false });

      const fresh = await conversations.addKey(
        id,
        a,
        envelope(a, b, { versions: { [b.id]: 2 } }),
      );
      expect((await say(id, a, fresh.key.id)).created).toBe(true);
      expect((await say(id, b, fresh.key.id)).created).toBe(true);
    });

    it('to a person on another server: recorded for delivery, in the conversation`s order', async () => {
      const a = await person();
      const elsewhere = await remotePerson();
      const { id, keyId } = await chat(a, elsewhere);
      const add = vi.spyOn(app.get(Outbox), 'add');

      const { message } = await say(id, a, keyId);
      // A repeat records nothing more.
      await say(id, a, keyId, { clientId: message.clientId });

      const recorded = add.mock.calls.map(([, outboxMessage]) => outboxMessage);
      add.mockRestore();
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        topic: MESSAGE_TOPICS.sent,
        key: `conversation:${id}`,
        payload: { conversationId: id, messageId: message.id },
      });
    });

    it('between people of this server nothing is recorded for delivery', async () => {
      const a = await person();
      const b = await person();
      const { id, keyId } = await chat(a, b);
      const add = vi.spyOn(app.get(Outbox), 'add');
      await say(id, a, keyId);
      expect(add).not.toHaveBeenCalled();
      add.mockRestore();
    });
  });

  describe('requests', () => {
    it('a stranger sends 5 messages and no files until they are answered', async () => {
      const stranger = await person();
      const b = await person();
      const { id, keyId } = await chat(stranger, b);

      expect(
        await codeOf(say(id, stranger, keyId, { attachmentIds: [newId()] })),
      ).toBe('403 CHAT_REQUEST_NO_FILES');
      for (let sent = 0; sent < 5; sent++) await say(id, stranger, keyId);
      expect(await codeOf(say(id, stranger, keyId))).toBe(
        '403 CHAT_REQUEST_LIMIT',
      );
      expect(
        await db.getRepository(Message).countBy({ conversationId: id }),
      ).toBe(5);

      // The answer accepts it.
      const from = emitted.length;
      await say(id, b, keyId);
      const { conversation } = await conversations.find(id, b.id);
      expect(conversation.acceptedAt).toBeInstanceOf(Date);
      expect(events(from, MESSAGE_EVENTS.accepted)).toEqual(
        expect.arrayContaining([
          { conversationId: id, actorId: stranger.id },
          { conversationId: id, actorId: b.id },
        ]),
      );
      const sixth = await say(id, stranger, keyId);
      expect(sixth.created).toBe(true);
    });

    it('a repeated client id is answered even when the limit is reached', async () => {
      const stranger = await person();
      const b = await person();
      const { id, keyId } = await chat(stranger, b);
      const first = await say(id, stranger, keyId);
      for (let sent = 1; sent < 5; sent++) await say(id, stranger, keyId);

      const again = await say(id, stranger, keyId, {
        clientId: first.message.clientId,
      });
      expect(again).toMatchObject({ created: false });
      expect(again.message.id).toBe(first.message.id);
    });

    it('tells the receiver of a request once, and of each message', async () => {
      const stranger = await person();
      const b = await person();
      const { id, keyId } = await chat(stranger, b);

      let from = emitted.length;
      const first = await say(id, stranger, keyId);
      expect(events(from, MESSAGE_EVENTS.requested)).toEqual([
        {
          conversationId: id,
          messageId: first.message.id,
          actorId: b.id,
          senderActorId: stranger.id,
        },
      ]);
      expect(events(from, MESSAGE_EVENTS.created)).toEqual(
        expect.arrayContaining([
          {
            conversationId: id,
            messageId: first.message.id,
            actorId: b.id,
            senderActorId: stranger.id,
            accepted: false,
          },
          expect.objectContaining({ actorId: stranger.id }),
        ]),
      );

      from = emitted.length;
      await say(id, stranger, keyId);
      expect(events(from, MESSAGE_EVENTS.requested)).toEqual([]);
      expect(events(from, MESSAGE_EVENTS.created)).toHaveLength(2);
    });
  });

  describe('blocks', () => {
    it('a message from another server waits for a block being made, and is dropped', async () => {
      for (const talkedBefore of [true, false]) {
        const b = await person();
        const friend = await remotePerson();
        await befriend(b, friend);
        if (talkedBefore)
          expect((await deliver(b, friend)).outcome).toBe('stored');
        const [low, high] = [b.id, friend.id].sort();
        let held!: () => void;
        let release!: () => void;
        const holding = new Promise<void>((resolve) => (held = resolve));
        // b blocks them meanwhile, as block() does: under the pair's lock.
        const blocking = db.transaction(async (manager) => {
          await lockPair(manager, low, high);
          await manager.getRepository(Block).insert({
            id: newId(),
            blockerActorId: b.id,
            blockedActorId: friend.id,
          });
          held();
          await new Promise<void>((resolve) => (release = resolve));
        });
        await holding;

        const arriving = deliver(b, friend);
        await new Promise((resolve) => setTimeout(resolve, 100));
        release();
        await blocking;

        expect((await arriving).outcome).toBe('dropped');
      }
    });

    it('the blocker cannot send; what the blocked person sends stays with them', async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const before = await say(id, b, keyId);
      await block(a, b);

      expect(await codeOf(say(id, a, keyId))).toBe(
        '403 MESSAGES_BLOCKED_BY_YOU',
      );

      const from = emitted.length;
      const { message, created } = await say(id, b, keyId);
      expect(created).toBe(true);
      expect(message.undelivered).toBe(true);
      // Only the sender is told, and only the sender's list moves.
      expect(events(from, MESSAGE_EVENTS.created)).toEqual([
        expect.objectContaining({ actorId: b.id, messageId: message.id }),
      ]);
      expect((await participant(id, b)).lastMessageId).toBe(message.id);
      expect((await participant(id, a)).lastMessageId).toBe(before.message.id);

      const mine = await conversations.page(id, b.id, { limit: 50 });
      expect(mine.items.map((row) => row.id)).toEqual([
        message.id,
        before.message.id,
      ]);
      const theirs = await conversations.page(id, a.id, { limit: 50 });
      expect(theirs.items.map((row) => row.id)).toEqual([before.message.id]);
      expect(await conversations.unread(a.id)).toEqual({
        messages: 1,
        requests: 0,
      });
    });
  });

  describe('page', () => {
    it('pages through a long chat newest first, and forward from a message', async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const sent: string[] = [];
      for (let n = 0; n < 120; n++)
        sent.push((await say(id, n % 2 ? a : b, keyId)).message.id);
      const newestFirst = [...sent].reverse();

      const first = await conversations.page(id, b.id, { limit: 50 });
      const second = await conversations.page(id, b.id, {
        limit: 50,
        before: first.items.at(-1)!.id,
      });
      const third = await conversations.page(id, b.id, {
        limit: 50,
        before: second.items.at(-1)!.id,
      });

      expect([first.hasMore, second.hasMore, third.hasMore]).toEqual([
        true,
        true,
        false,
      ]);
      expect(
        [...first.items, ...second.items, ...third.items].map((row) => row.id),
      ).toEqual(newestFirst);
      expect(third.items).toHaveLength(20);

      const forward = await conversations.page(id, a.id, {
        limit: 100,
        after: sent[9],
      });
      expect(forward.items.map((row) => row.id)).toEqual(sent.slice(10, 110));
      expect(forward.hasMore).toBe(true);
      const rest = await conversations.page(id, a.id, {
        limit: 100,
        after: forward.items.at(-1)!.id,
      });
      expect(rest.items.map((row) => row.id)).toEqual(sent.slice(110));
      expect(rest.hasMore).toBe(false);
    });
  });

  describe('read state', () => {
    it('counts the other person`s messages after the last one read', async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const none = { messages: 0, requests: 0 };
      expect(await conversations.unread(b.id)).toEqual(none);

      const first = await say(id, a, keyId);
      const second = await say(id, a, keyId);
      await say(id, b, keyId);
      const third = await say(id, a, keyId);

      // Three from the other person; one's own never count.
      expect(await conversations.unread(b.id)).toEqual({
        ...none,
        messages: 3,
      });
      expect(await conversations.unread(a.id)).toEqual({
        ...none,
        messages: 1,
      });

      const from = emitted.length;
      await conversations.markRead(id, b.id, second.message.id);
      expect(await conversations.unread(b.id)).toEqual({
        ...none,
        messages: 1,
      });
      expect(events(from, MESSAGE_EVENTS.read)).toEqual([
        { conversationId: id, actorId: b.id, upTo: second.message.id },
      ]);

      // Never backwards.
      await conversations.markRead(id, b.id, first.message.id);
      expect(await conversations.unread(b.id)).toEqual({
        ...none,
        messages: 1,
      });
      expect((await participant(id, b)).lastReadMessageId).toBe(
        second.message.id,
      );

      // A deleted message is not unread.
      await conversations.remove(id, third.message.id, a);
      expect(await conversations.unread(b.id)).toEqual(none);

      expect(await codeOf(conversations.markRead(id, b.id, newId()))).toBe(
        '404 MESSAGE_NOT_FOUND',
      );
      expect(
        await codeOf(
          conversations.markRead(id, (await person()).id, first.message.id),
        ),
      ).toBe('404 CONVERSATION_NOT_FOUND');
    });
  });

  describe('lists', () => {
    it('a request shows to its receiver once it has a message, apart from chats', async () => {
      const stranger = await person();
      const b = await person();
      const friend = await person();
      await befriend(b, friend);
      const request = await chat(stranger, b);
      const page = { limit: 20 };

      // Opened, nothing said yet: in nobody's lists.
      expect((await conversations.list(b.id, 'requests', page)).items).toEqual(
        [],
      );
      expect(
        (await conversations.list(stranger.id, 'chats', page)).items,
      ).toEqual([]);

      const first = await say(request.id, stranger, request.keyId);
      const second = await say(request.id, stranger, request.keyId);

      const requests = await conversations.list(b.id, 'requests', page);
      expect(requests.nextCursor).toBeNull();
      expect(requests.items).toHaveLength(1);
      expect(requests.items[0]).toMatchObject({
        otherActorId: stranger.id,
        state: 'request_received',
        blockedByMe: false,
        lastMessageId: second.message.id,
        unreadCount: 2,
      });
      expect(requests.items[0].conversation.id).toBe(request.id);
      expect(requests.items[0].lastMessageAt).toBeInstanceOf(Date);
      expect((await conversations.list(b.id, 'chats', page)).items).toEqual([]);
      expect(await conversations.unread(b.id)).toEqual({
        messages: 0,
        requests: 1,
      });

      // For who asked it is a chat that waits.
      const asked = await conversations.list(stranger.id, 'chats', page);
      expect(asked.items).toHaveLength(1);
      expect(asked.items[0]).toMatchObject({
        otherActorId: b.id,
        state: 'request_sent',
        unreadCount: 0,
      });
      expect(
        (await conversations.list(stranger.id, 'requests', page)).items,
      ).toEqual([]);

      // A friend's chat is a chat for both, and the newest activity comes first.
      const accepted = await chat(b, friend);
      await say(accepted.id, friend, accepted.keyId);
      await say(request.id, b, request.keyId);
      const chats = await conversations.list(b.id, 'chats', page);
      expect(chats.items.map((row) => row.conversation.id)).toEqual([
        request.id,
        accepted.id,
      ]);
      expect(chats.items.map((row) => row.state)).toEqual([
        'accepted',
        'accepted',
      ]);
      expect((await conversations.list(b.id, 'requests', page)).items).toEqual(
        [],
      );
      expect(first.message.id < second.message.id).toBe(true);
    });

    it('pages by the newest message, and marks who the viewer blocked', async () => {
      const a = await person();
      const others = [await person(), await person(), await person()];
      const ids: string[] = [];
      for (const other of others) {
        await befriend(a, other);
        const { id, keyId } = await chat(a, other);
        await say(id, other, keyId);
        ids.push(id);
      }
      await block(a, others[1]);

      const first = await conversations.list(a.id, 'chats', { limit: 2 });
      expect(first.items.map((row) => row.conversation.id)).toEqual([
        ids[2],
        ids[1],
      ]);
      expect(first.items.map((row) => row.blockedByMe)).toEqual([false, true]);
      expect(first.nextCursor).toBe(first.items[1].lastMessageId);
      const second = await conversations.list(a.id, 'chats', {
        limit: 2,
        cursor: first.nextCursor!,
      });
      expect(second.items.map((row) => row.conversation.id)).toEqual([ids[0]]);
      expect(second.nextCursor).toBeNull();
    });

    it('a request from someone the viewer blocked is not listed', async () => {
      const stranger = await person();
      const b = await person();
      const { id, keyId } = await chat(stranger, b);
      await say(id, stranger, keyId);
      await block(b, stranger);

      expect(
        (await conversations.list(b.id, 'requests', { limit: 20 })).items,
      ).toEqual([]);
      expect(await conversations.unread(b.id)).toEqual({
        messages: 0,
        requests: 0,
      });
    });
  });

  describe('receive', () => {
    it('stores a friend`s message from another server in an accepted conversation', async () => {
      const b = await person();
      const elsewhere = await remotePerson();
      await befriend(b, elsewhere);
      const uri = `https://remote.example/e2ee/messages/${newId()}`;
      const keyId = randomUUID();

      const from = emitted.length;
      const result = await deliver(b, elsewhere, { uri, keyId });

      if (result.outcome !== 'stored') throw new Error(result.outcome);
      expect(result.conversation).toMatchObject({
        openedByActorId: elsewhere.id,
      });
      expect(result.conversation.acceptedAt).toBeInstanceOf(Date);
      expect(result.message).toMatchObject({
        uri,
        keyId,
        senderActorId: elsewhere.id,
        undelivered: false,
      });
      expect((await participant(result.conversation.id, b)).lastMessageId).toBe(
        result.message.id,
      );
      expect(events(from, MESSAGE_EVENTS.created)).toEqual([
        {
          conversationId: result.conversation.id,
          messageId: result.message.id,
          actorId: b.id,
          senderActorId: elsewhere.id,
          accepted: true,
        },
      ]);
      expect(events(from, MESSAGE_EVENTS.requested)).toEqual([]);

      // The same message pushed again, or found by the catch-up.
      expect(await deliver(b, elsewhere, { uri })).toEqual({
        outcome: 'duplicate',
      });
      expect(
        await db
          .getRepository(Message)
          .countBy({ conversationId: result.conversation.id }),
      ).toBe(1);
    });

    it('lists a key the message names and this server lacks, until it is stored', async () => {
      const b = await person();
      const elsewhere = await remotePerson();
      await befriend(b, elsewhere);
      const sent = envelope(elsewhere, b);
      const result = await deliver(b, elsewhere, { keyId: sent.keyId });
      if (result.outcome !== 'stored') throw new Error(result.outcome);
      const { conversation } = result;

      expect(await conversations.missingKeyIds(conversation.id)).toEqual([
        sent.keyId,
      ]);

      const from = emitted.length;
      expect(
        await conversations.storeRemoteKey(conversation, elsewhere, sent),
      ).toBe(true);
      // Fetched twice: still one.
      expect(
        await conversations.storeRemoteKey(conversation, elsewhere, sent),
      ).toBe(true);

      expect(await conversations.missingKeyIds(conversation.id)).toEqual([]);
      const keys = await conversations.keys(conversation.id);
      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatchObject({
        id: sent.keyId,
        creatorActorId: elsewhere.id,
      });
      expect(events(from, MESSAGE_EVENTS.keyAdded)).toEqual([
        { conversationId: conversation.id, keyId: sent.keyId, actorId: b.id },
      ]);
      // An envelope for other people is not this conversation's.
      expect(
        await conversations.storeRemoteKey(
          conversation,
          elsewhere,
          envelope(elsewhere, await person()),
        ),
      ).toBe(false);
      expect(await conversations.keys(conversation.id)).toHaveLength(1);
    });

    it('a stranger`s first message opens a request, held to 5 messages and no files', async () => {
      const b = await person();
      const stranger = await remotePerson();

      const from = emitted.length;
      const first = await deliver(b, stranger);
      if (first.outcome !== 'stored') throw new Error(first.outcome);
      expect(first.conversation.acceptedAt).toBeNull();
      expect(events(from, MESSAGE_EVENTS.requested)).toEqual([
        {
          conversationId: first.conversation.id,
          messageId: first.message.id,
          actorId: b.id,
          senderActorId: stranger.id,
        },
      ]);

      expect(
        await deliver(b, stranger, {
          attachments: [{ id: randomUUID(), size: 1000 }],
        }),
      ).toEqual({ outcome: 'dropped' });
      for (let n = 1; n < 5; n++)
        expect((await deliver(b, stranger)).outcome).toBe('stored');
      expect(await deliver(b, stranger)).toEqual({ outcome: 'dropped' });
      expect(events(from, MESSAGE_EVENTS.requested)).toHaveLength(1);

      const requests = await conversations.list(b.id, 'requests', {
        limit: 20,
      });
      expect(requests.items).toHaveLength(1);
      expect(requests.items[0]).toMatchObject({
        state: 'request_received',
        unreadCount: 5,
      });
    });

    it('a stranger`s first message with files opens nothing', async () => {
      const b = await person();
      const stranger = await remotePerson();
      expect(
        await deliver(b, stranger, {
          attachments: [{ id: randomUUID(), size: 1000 }],
        }),
      ).toEqual({ outcome: 'dropped' });
      expect(await conversations.between(b.id, stranger.id)).toBeNull();
    });

    it('an answer from another server accepts the request a person here sent', async () => {
      const a = await person();
      const elsewhere = await remotePerson();
      const { id, keyId } = await chat(a, elsewhere);
      await say(id, a, keyId);

      const from = emitted.length;
      const result = await deliver(a, elsewhere, { keyId });

      if (result.outcome !== 'stored') throw new Error(result.outcome);
      expect(result.conversation.id).toBe(id);
      expect(result.conversation.acceptedAt).toBeInstanceOf(Date);
      expect(events(from, MESSAGE_EVENTS.accepted)).toEqual([
        { conversationId: id, actorId: a.id },
      ]);
      expect(events(from, MESSAGE_EVENTS.created)).toEqual([
        expect.objectContaining({ actorId: a.id, accepted: true }),
      ]);
    });

    it('drops what comes from someone the person blocked, or whose request they declined', async () => {
      const b = await person();
      const blocked = await remotePerson();
      const declined = await remotePerson();
      await befriend(b, blocked);
      await block(b, blocked);
      const request = await deliver(b, declined);
      if (request.outcome !== 'stored') throw new Error(request.outcome);
      await db.query(
        `UPDATE "conversations" SET "declined_at" = now() WHERE "id" = $1`,
        [request.conversation.id],
      );

      const from = emitted.length;
      expect(await deliver(b, blocked)).toEqual({ outcome: 'dropped' });
      expect(await deliver(b, declined)).toEqual({ outcome: 'dropped' });
      expect(emitted.slice(from)).toEqual([]);
      expect(
        await db.getRepository(Message).countBy({ senderActorId: blocked.id }),
      ).toBe(0);
    });

    it('a first message dropped for a block leaves an empty conversation, in no list, for the unblock to mark', async () => {
      const b = await person();
      const friend = await remotePerson();
      const stranger = await remotePerson();
      await befriend(b, friend);
      await block(b, friend);
      await block(b, stranger);

      expect(await deliver(b, friend)).toEqual({ outcome: 'dropped' });
      expect(await deliver(b, stranger)).toEqual({ outcome: 'dropped' });

      const withFriend = await conversations.between(b.id, friend.id);
      const withStranger = await conversations.between(b.id, stranger.id);
      expect(withFriend).toMatchObject({
        openedByActorId: friend.id,
        acceptedAt: expect.any(Date),
      });
      expect(withStranger).toMatchObject({
        openedByActorId: stranger.id,
        acceptedAt: null,
        declinedAt: null,
      });
      for (const list of ['chats', 'requests'] as const)
        expect(
          (await conversations.list(b.id, list, { limit: 20 })).items,
        ).toEqual([]);
      expect(await conversations.unread(b.id)).toEqual({
        messages: 0,
        requests: 0,
      });

      // What they sent then is not to arrive after the unblock either.
      await conversations.unblock(b, stranger);
      expect((await participant(withStranger!.id, b)).catchUpDiscard).toBe(
        true,
      );
      // And what comes after it is a request as any other.
      const after = await deliver(b, stranger);
      expect(after).toMatchObject({
        outcome: 'stored',
        conversation: { id: withStranger!.id },
      });
    });

    it('keeps a row for each file a message announces, to fetch when asked for', async () => {
      const b = await person();
      const elsewhere = await remotePerson();
      await befriend(b, elsewhere);
      const files = [
        { id: randomUUID(), size: 1000 },
        { id: randomUUID(), size: 26220812 },
      ];

      const result = await deliver(b, elsewhere, { attachments: files });

      if (result.outcome !== 'stored') throw new Error(result.outcome);
      const rows = await db
        .getRepository(MessageAttachment)
        .findBy({ messageId: result.message.id });
      const byId = (a: { id: string | null }, b: { id: string | null }) =>
        String(a.id).localeCompare(String(b.id));
      expect(
        rows
          .map((row) => ({ id: row.remoteId, size: row.byteSize }))
          .sort(byId),
      ).toEqual([...files].sort(byId));
      expect(rows.every((row) => row.storageKey === null)).toBe(true);
      expect(rows.every((row) => row.uploaderActorId === elsewhere.id)).toBe(
        true,
      );
    });
  });

  describe('answering a request', () => {
    /** `stranger` wrote to `b` twice; they are not friends. */
    const waiting = async (stranger: Actor, b: Actor) => {
      const { id, keyId } = await chat(stranger, b);
      await say(id, stranger, keyId);
      await say(id, stranger, keyId);
      return { id, keyId };
    };
    const forbidden = '403 FORBIDDEN';

    it('accept: only who was asked, and once is enough', async () => {
      const stranger = await person();
      const b = await person();
      const { id } = await waiting(stranger, b);

      expect(await codeOf(conversations.accept(id, stranger))).toBe(forbidden);
      expect(await codeOf(conversations.accept(id, await person()))).toBe(
        '404 CONVERSATION_NOT_FOUND',
      );

      const from = emitted.length;
      const accepted = await conversations.accept(id, b);
      expect(accepted.acceptedAt).toBeInstanceOf(Date);
      expect(events(from, MESSAGE_EVENTS.accepted)).toEqual(
        expect.arrayContaining([
          { conversationId: id, actorId: stranger.id },
          { conversationId: id, actorId: b.id },
        ]),
      );
      // Again, by either of them: as it is, and nobody is told twice.
      const again = emitted.length;
      expect((await conversations.accept(id, b)).acceptedAt).toEqual(
        accepted.acceptedAt,
      );
      expect((await conversations.accept(id, stranger)).id).toBe(id);
      expect(events(again, MESSAGE_EVENTS.accepted)).toEqual([]);
      expect(await conversations.unread(b.id)).toEqual({
        messages: 2,
        requests: 0,
      });
    });

    it('accept tells the server of who asked from elsewhere', async () => {
      const b = await person();
      const stranger = await remotePerson();
      const first = await deliver(b, stranger);
      if (first.outcome !== 'stored') throw new Error(first.outcome);
      const id = first.conversation.id;

      const add = vi.spyOn(app.get(Outbox), 'add');
      await conversations.accept(id, b);
      await conversations.accept(id, b);
      const recorded = add.mock.calls.map(([, outboxMessage]) => outboxMessage);
      add.mockRestore();

      expect(recorded).toEqual([
        expect.objectContaining({
          topic: MESSAGE_TOPICS.accepted,
          key: `conversation:${id}`,
          payload: { conversationId: id },
        }),
      ]);
    });

    it('an answer says it itself: the message is all that is recorded', async () => {
      const b = await person();
      const stranger = await remotePerson();
      const sent = envelope(stranger, b);
      const first = await deliver(b, stranger, { keyId: sent.keyId });
      if (first.outcome !== 'stored') throw new Error(first.outcome);
      await conversations.storeRemoteKey(first.conversation, stranger, sent);

      const add = vi.spyOn(app.get(Outbox), 'add');
      await say(first.conversation.id, b, sent.keyId);
      const recorded = add.mock.calls.map(([, outboxMessage]) => outboxMessage);
      add.mockRestore();

      expect(recorded).toEqual([
        expect.objectContaining({ topic: MESSAGE_TOPICS.sent }),
      ]);
    });

    it('decline: the request and its messages are gone for who declined, and stay for who asked', async () => {
      const stranger = await person();
      const b = await person();
      const { id, keyId } = await waiting(stranger, b);
      await conversations.markRead(
        id,
        b.id,
        (await conversations.page(id, b.id, { limit: 1 })).items[0].id,
      );

      expect(await codeOf(conversations.decline(id, stranger))).toBe(forbidden);
      const from = emitted.length;
      await conversations.decline(id, b);
      await conversations.decline(id, b);

      const { conversation } = await conversations.find(id, b.id);
      expect(conversation.declinedAt).toBeInstanceOf(Date);
      expect(conversation.acceptedAt).toBeNull();
      expect(await participant(id, b)).toMatchObject({
        lastMessageId: null,
        lastReadMessageId: null,
      });
      const rows = await db
        .getRepository(Message)
        .findBy({ conversationId: id });
      expect(rows.map((row) => row.undelivered)).toEqual([true, true]);
      expect((await conversations.page(id, b.id, { limit: 50 })).items).toEqual(
        [],
      );
      expect(
        (await conversations.page(id, stranger.id, { limit: 50 })).items,
      ).toHaveLength(2);
      // Who asked hears nothing.
      expect(
        emitted
          .slice(from)
          .filter((event) => event.payload.actorId === stranger.id),
      ).toEqual([]);

      // Their next message is theirs alone, and raises no request again.
      const next = emitted.length;
      const { message } = await say(id, stranger, keyId);
      expect(message.undelivered).toBe(true);
      expect(events(next, MESSAGE_EVENTS.requested)).toEqual([]);
      expect(await conversations.unread(b.id)).toEqual({
        messages: 0,
        requests: 0,
      });
      // An accepted conversation is not declined.
      await conversations.accept(id, b);
      expect(await codeOf(conversations.decline(id, b))).toBe(forbidden);
    });

    it('decline: what came from another server is emptied, and what it sends later is never taken', async () => {
      const b = await person();
      const stranger = await remotePerson();
      const first = await deliver(b, stranger, {
        keyId: envelope(stranger, b).keyId,
      });
      if (first.outcome !== 'stored') throw new Error(first.outcome);
      const id = first.conversation.id;
      await deliver(b, stranger);

      await conversations.decline(id, b);

      // Kept with no ciphertext, for b to never see: an Accept later names the first.
      const rows = await db
        .getRepository(Message)
        .findBy({ conversationId: id });
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.ciphertext).toBeNull();
        expect(row.deletedAt).toBeInstanceOf(Date);
        expect(row.undelivered).toBe(true);
      }
      expect((await conversations.page(id, b.id, { limit: 50 })).items).toEqual(
        [],
      );
      expect(await deliver(b, stranger)).toEqual({ outcome: 'dropped' });
      expect((await participant(id, b)).catchUpDiscard).toBe(false);

      // Accepting it after all: what was sent meanwhile must not come later.
      await conversations.accept(id, b);
      expect((await participant(id, b)).catchUpDiscard).toBe(true);
    });

    it('writing to who was declined reopens it, and what they sent meanwhile is not fetched', async () => {
      const b = await person();
      const stranger = await remotePerson();
      const sent = envelope(stranger, b);
      const first = await deliver(b, stranger, { keyId: sent.keyId });
      if (first.outcome !== 'stored') throw new Error(first.outcome);
      const id = first.conversation.id;
      await conversations.storeRemoteKey(first.conversation, stranger, sent);
      await conversations.decline(id, b);

      await say(id, b, sent.keyId);

      const { conversation } = await conversations.find(id, b.id);
      expect(conversation.acceptedAt).toBeInstanceOf(Date);
      expect(conversation.declinedAt).toBeNull();
      expect((await participant(id, b)).catchUpDiscard).toBe(true);
      expect((await deliver(b, stranger)).outcome).toBe('stored');
    });

    it('accepting a request that was never declined leaves the catch-up as it is', async () => {
      const b = await person();
      const stranger = await remotePerson();
      const first = await deliver(b, stranger);
      if (first.outcome !== 'stored') throw new Error(first.outcome);

      await conversations.accept(first.conversation.id, b);

      expect((await participant(first.conversation.id, b)).catchUpDiscard).toBe(
        false,
      );
    });

    it('the other server says its person accepted the request a person here sent', async () => {
      const a = await person();
      const elsewhere = await remotePerson();
      const { id, keyId } = await chat(a, elsewhere);
      await say(id, a, keyId);
      const stranger = await remotePerson();
      const theirs = await deliver(a, stranger);
      if (theirs.outcome !== 'stored') throw new Error(theirs.outcome);

      // Not theirs to accept: they asked.
      expect(
        await conversations.acceptedByOther(
          theirs.conversation.id,
          stranger.id,
        ),
      ).toBe(false);
      expect(await conversations.acceptedByOther(id, stranger.id)).toBe(false);

      const from = emitted.length;
      const add = vi.spyOn(app.get(Outbox), 'add');
      expect(await conversations.acceptedByOther(id, elsewhere.id)).toBe(true);
      expect(await conversations.acceptedByOther(id, elsewhere.id)).toBe(false);
      expect(add).not.toHaveBeenCalled();
      add.mockRestore();

      expect(
        (await conversations.find(id, a.id)).conversation.acceptedAt,
      ).toBeInstanceOf(Date);
      expect(events(from, MESSAGE_EVENTS.accepted)).toEqual([
        { conversationId: id, actorId: a.id },
      ]);
    });

    it('a new friendship accepts what waits between the two, also what was declined', async () => {
      const stranger = await person();
      const b = await person();
      const { id } = await waiting(stranger, b);
      await conversations.decline(id, b);

      // Nothing between these two: nothing happens.
      await conversations.acceptBetween(b.id, (await person()).id);
      const from = emitted.length;
      await conversations.acceptBetween(b.id, stranger.id);
      await conversations.acceptBetween(stranger.id, b.id);

      const { conversation } = await conversations.find(id, b.id);
      expect(conversation.acceptedAt).toBeInstanceOf(Date);
      expect(conversation.declinedAt).toBeNull();
      expect(events(from, MESSAGE_EVENTS.accepted)).toHaveLength(2);
    });
  });

  describe('block and unblock', () => {
    it('keeps who blocked whom, once, and lists the newest first', async () => {
      const a = await person();
      const others = [await person(), await person(), await remotePerson()];

      for (const other of others) await conversations.block(a, other);
      await conversations.block(a, others[0]);

      expect(await conversations.isBlocked(a.id, others[0].id)).toBe(true);
      expect(await conversations.isBlocked(others[0].id, a.id)).toBe(false);
      const first = await conversations.blocks(a.id, { limit: 2 });
      expect(first.items.map((row) => row.blockedActorId)).toEqual([
        others[2].id,
        others[1].id,
      ]);
      expect(first.nextCursor).toBe(first.items[1].id);
      const second = await conversations.blocks(a.id, {
        limit: 2,
        cursor: first.nextCursor!,
      });
      expect(second.items.map((row) => row.blockedActorId)).toEqual([
        others[0].id,
      ]);
      expect(second.nextCursor).toBeNull();

      await conversations.unblock(a, others[0]);
      await conversations.unblock(a, others[0]);
      expect(await conversations.isBlocked(a.id, others[0].id)).toBe(false);
      expect(
        (await conversations.blocks(others[0].id, { limit: 20 })).items,
      ).toEqual([]);
    });

    it('declines a request that waits from who is blocked, and no other', async () => {
      const stranger = await person();
      const b = await person();
      const friend = await person();
      const asked = await person();
      const silent = await person();
      await befriend(b, friend);
      const request = await chat(stranger, b);
      await say(request.id, stranger, request.keyId);
      const accepted = await chat(friend, b);
      await say(accepted.id, friend, accepted.keyId);
      // A request of b's own, and one that says nothing yet.
      const mine = await chat(b, asked);
      await say(mine.id, b, mine.keyId);
      const empty = await chat(silent, b);

      for (const other of [stranger, friend, asked, silent])
        await conversations.block(b, other);

      const state = async (id: string) =>
        (await conversations.find(id, b.id)).conversation;
      expect((await state(request.id)).declinedAt).toBeInstanceOf(Date);
      expect((await participant(request.id, b)).lastMessageId).toBeNull();
      expect(
        (await conversations.page(request.id, b.id, { limit: 50 })).items,
      ).toEqual([]);
      for (const kept of [accepted, mine, empty])
        expect((await state(kept.id)).declinedAt).toBeNull();
      // The chat with the friend keeps what both have.
      expect(
        (await conversations.page(accepted.id, b.id, { limit: 50 })).items,
      ).toHaveLength(1);
      expect(await codeOf(conversations.block(b, b))).toBe('422 BLOCK_SELF');
    });

    it('after a block of someone elsewhere is taken back, what they sent meanwhile is not fetched', async () => {
      const a = await person();
      const elsewhere = await remotePerson();
      await befriend(a, elsewhere);
      const { id } = await chat(a, elsewhere);
      const local = await chat(a, await person());

      // Nothing was blocked: nothing was dropped.
      await conversations.unblock(a, elsewhere);
      expect((await participant(id, a)).catchUpDiscard).toBe(false);
      await conversations.block(a, elsewhere);
      expect((await participant(id, a)).catchUpDiscard).toBe(false);
      await conversations.unblock(a, elsewhere);

      expect((await participant(id, a)).catchUpDiscard).toBe(true);
      expect((await participant(local.id, a)).catchUpDiscard).toBe(false);
    });
  });

  describe('catch-up', () => {
    const MINUTE = 60_000;
    /** `a`, here, in a chat with a friend on another server. */
    const withRemote = async () => {
      const a = await person();
      const elsewhere = await remotePerson();
      await befriend(a, elsewhere);
      const { id } = await chat(a, elsewhere);
      return { a, elsewhere, id };
    };
    const askedAgo = (id: string, a: Actor, ms: number) =>
      db
        .getRepository(ConversationParticipant)
        .update(
          { conversationId: id, actorId: a.id },
          { catchUpAskedAt: new Date(Date.now() - ms) },
        );

    it('begins once in the time given, from where the last run stopped', async () => {
      const { a, id } = await withRemote();

      expect(await conversations.beginCatchUp(id, a.id, MINUTE)).toEqual({
        cursor: null,
        discard: false,
      });
      expect((await participant(id, a)).catchUpAskedAt).toEqual(
        expect.any(Date),
      );
      expect(await conversations.beginCatchUp(id, a.id, MINUTE)).toBeNull();

      await askedAgo(id, a, MINUTE - 5000);
      expect(await conversations.beginCatchUp(id, a.id, MINUTE)).toBeNull();
      await askedAgo(id, a, MINUTE + 1000);
      await db
        .getRepository(ConversationParticipant)
        .update({ conversationId: id, actorId: a.id }, { catchUpCursor: 'c1' });
      expect(await conversations.beginCatchUp(id, a.id, MINUTE)).toEqual({
        cursor: 'c1',
        discard: false,
      });
    });

    it('does not wait when what was sent meanwhile is to be moved past', async () => {
      const { a, elsewhere, id } = await withRemote();
      await conversations.beginCatchUp(id, a.id, MINUTE);
      await conversations.block(a, elsewhere);
      await conversations.unblock(a, elsewhere);

      const begun = { cursor: null, discard: true };
      expect(await conversations.beginCatchUp(id, a.id, MINUTE)).toEqual(begun);
      expect(await conversations.beginCatchUp(id, a.id, MINUTE)).toEqual(begun);
    });

    it('never begins while the person blocks the other one, for a request they declined, or for anyone else', async () => {
      const { a, elsewhere, id } = await withRemote();
      const outsider = await person();
      const b = await person();
      const stranger = await remotePerson();
      const request = await deliver(b, stranger);
      if (request.outcome !== 'stored') throw new Error(request.outcome);
      await conversations.decline(request.conversation.id, b);

      await conversations.block(a, elsewhere);
      expect(await conversations.beginCatchUp(id, a.id, MINUTE)).toBeNull();
      expect(
        await conversations.beginCatchUp(request.conversation.id, b.id, MINUTE),
      ).toBeNull();
      expect(
        await conversations.beginCatchUp(id, outsider.id, MINUTE),
      ).toBeNull();
      expect((await participant(id, a)).catchUpAskedAt).toBeNull();

      // That the other person blocks them is never a reason here.
      await conversations.unblock(a, elsewhere);
      await block(elsewhere, a);
      expect(await conversations.beginCatchUp(id, a.id, MINUTE)).not.toBeNull();
    });

    it('moves the cursor only from where the run read it, in the mode it began in', async () => {
      const { a, elsewhere, id } = await withRemote();
      const move = (
        from: string | null,
        to: string | null,
        more: { discard?: boolean; finished?: boolean } = {},
      ) =>
        conversations.moveCatchUp(id, a.id, {
          from,
          to,
          discard: false,
          finished: false,
          ...more,
        });

      expect(await move(null, 'c1')).toBe(true);
      // Another run was here first.
      expect(await move(null, 'c2')).toBe(false);
      expect(await move('c1', 'c2')).toBe(true);
      expect((await participant(id, a)).catchUpCursor).toBe('c2');

      // A block was taken back meanwhile: a run that stores stops.
      await conversations.block(a, elsewhere);
      await conversations.unblock(a, elsewhere);
      expect(await move('c2', 'c3')).toBe(false);
      expect(await move('c2', 'c3', { discard: true })).toBe(true);
      expect((await participant(id, a)).catchUpDiscard).toBe(true);
      // At the end, with nothing new to move past, it is over.
      expect(await move('c3', 'c3', { discard: true, finished: true })).toBe(
        true,
      );
      expect(await participant(id, a)).toMatchObject({
        catchUpCursor: 'c3',
        catchUpDiscard: false,
      });
    });
  });

  describe('remove', () => {
    it('empties the row for both people, and only its sender may', async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const { message } = await say(id, a, keyId);

      expect(await codeOf(conversations.remove(id, message.id, b))).toBe(
        '404 MESSAGE_NOT_FOUND',
      );
      expect(await codeOf(conversations.remove(id, newId(), a))).toBe(
        '404 MESSAGE_NOT_FOUND',
      );

      const from = emitted.length;
      await conversations.remove(id, message.id, a);
      // Again changes nothing and tells nobody.
      await conversations.remove(id, message.id, a);

      const { items } = await conversations.page(id, b.id, { limit: 50 });
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ id: message.id, ciphertext: null });
      expect(items[0].deletedAt).toBeInstanceOf(Date);
      expect(events(from, MESSAGE_EVENTS.deleted)).toEqual(
        expect.arrayContaining([
          { conversationId: id, messageId: message.id, actorId: a.id },
          { conversationId: id, messageId: message.id, actorId: b.id },
        ]),
      );
      expect(events(from, MESSAGE_EVENTS.deleted)).toHaveLength(2);
    });

    it('tells the other person`s server, and takes a deletion from it', async () => {
      const a = await person();
      const elsewhere = await remotePerson();
      await befriend(a, elsewhere);
      const { id, keyId } = await chat(a, elsewhere);
      const mine = await say(id, a, keyId);
      const theirs = await deliver(a, elsewhere, { keyId });
      if (theirs.outcome !== 'stored') throw new Error(theirs.outcome);

      const add = vi.spyOn(app.get(Outbox), 'add');
      await conversations.remove(id, mine.message.id, a);
      const recorded = add.mock.calls.map(([, outboxMessage]) => outboxMessage);
      add.mockRestore();
      expect(recorded).toEqual([
        expect.objectContaining({
          topic: MESSAGE_TOPICS.deleted,
          key: `conversation:${id}`,
          payload: {
            conversationId: id,
            uri: mine.message.uri,
            senderActorId: a.id,
            recipientActorId: elsewhere.id,
          },
        }),
      ]);

      // Only its sender's server deletes a message.
      expect(await conversations.removeRemote(theirs.message.uri, a.id)).toBe(
        false,
      );
      expect(
        await conversations.removeRemote(theirs.message.uri, elsewhere.id),
      ).toBe(true);
      expect(
        await conversations.removeRemote(theirs.message.uri, elsewhere.id),
      ).toBe(false);
      const stored = await conversations.byUri(theirs.message.uri);
      expect(stored).toMatchObject({ ciphertext: null });
      expect(stored?.deletedAt).toBeInstanceOf(Date);
    });
  });

  describe('attachments', () => {
    const uploaded = async (conversationId: string, uploader: Actor) => {
      const id = newId();
      await db.getRepository(MessageAttachment).insert({
        id,
        conversationId,
        uploaderActorId: uploader.id,
        messageId: null,
        storageKey: `e2ee/${randomBytes(32).toString('hex')}`,
        byteSize: 1000,
        remoteId: null,
      });
      return id;
    };
    const messageOf = async (attachmentId: string) =>
      (
        await db
          .getRepository(MessageAttachment)
          .findOneByOrFail({ id: attachmentId })
      ).messageId;

    it('a message takes the sender`s own uploads, each once', async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const other = await chat(a, await person());
      const [one, two, theirs, elsewhere] = [
        await uploaded(id, a),
        await uploaded(id, a),
        await uploaded(id, b),
        await uploaded(other.id, a),
      ];
      const invalid = '422 ATTACHMENT_INVALID';

      const { message } = await say(id, a, keyId, {
        attachmentIds: [one, two],
      });
      expect(await messageOf(one)).toBe(message.id);
      expect(await messageOf(two)).toBe(message.id);

      // Used already, someone else's, another conversation's, unknown, twice.
      for (const attachmentIds of [[one], [theirs], [elsewhere], [newId()]])
        expect(await codeOf(say(id, a, keyId, { attachmentIds }))).toBe(
          invalid,
        );
      const fresh = await uploaded(id, a);
      expect(
        await codeOf(say(id, a, keyId, { attachmentIds: [fresh, fresh] })),
      ).toBe(invalid);
      // A refused message stores nothing and takes nothing.
      expect(await messageOf(fresh)).toBeNull();
      expect(await messageOf(theirs)).toBeNull();
      expect(
        await db.getRepository(Message).countBy({ conversationId: id }),
      ).toBe(1);
    });

    /** Whether the media disk has the file. */
    const onDisk = (storageKey: string) =>
      access(
        join(
          resolve(
            app
              .get<ConfigService<Env, true>>(ConfigService)
              .get('MEDIA_DIR', { infer: true }),
          ),
          storageKey,
        ),
      ).then(
        () => true,
        () => false,
      );
    /** What a device uploads: it starts as an encrypted file does. */
    const encrypted = () =>
      Buffer.concat([Buffer.from(FILE_MAGIC_HEX, 'hex'), randomBytes(64)]);

    it('a file is for who sees its message, and an upload for who made it', async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const waiting = await conversations.upload(id, a, encrypted());
      const seen = await conversations.upload(id, a, encrypted());
      await say(id, a, keyId, { attachmentIds: [seen.id] });
      // What a writes from here on stays with a.
      await block(b, a);
      const unseen = await conversations.upload(id, a, encrypted());
      const { message } = await say(id, a, keyId, {
        attachmentIds: [unseen.id],
      });
      expect(message.undelivered).toBe(true);

      for (const file of [waiting, seen, unseen])
        expect((await conversations.attachment(id, file.id, a.id)).id).toBe(
          file.id,
        );
      const theirs = await conversations.attachment(id, seen.id, b.id);
      expect(theirs.storageKey).toMatch(
        /^e2ee\/(?:[0-9a-f]{3}\/){10}[0-9a-f]{2}\/[0-9a-f]{32}$/,
      );
      expect(theirs.byteSize).toBe(69);
      expect(await onDisk(theirs.storageKey!)).toBe(true);
      for (const file of [waiting, unseen])
        expect(await codeOf(conversations.attachment(id, file.id, b.id))).toBe(
          '404 ATTACHMENT_NOT_FOUND',
        );
      expect(
        await codeOf(
          conversations.attachment(id, seen.id, (await person()).id),
        ),
      ).toBe('404 CONVERSATION_NOT_FOUND');
    });

    it('a deletion from another server deletes the message`s files, also one fetched from there', async () => {
      const b = await person();
      const elsewhere = await remotePerson();
      await befriend(b, elsewhere);
      const uri = `https://remote.example/e2ee/messages/${newId()}`;
      const result = await deliver(b, elsewhere, {
        uri,
        attachments: [
          { id: randomUUID(), size: 1000 },
          { id: randomUUID(), size: 2000 },
        ],
      });
      if (result.outcome !== 'stored') throw new Error(result.outcome);
      const attachments = db.getRepository(MessageAttachment);
      const [fetched] = await attachments.findBy({
        messageId: result.message.id,
      });
      // As after someone asked for it: its ciphertext is here now.
      const storageKey = await app.get(OpaqueFiles).put(randomBytes(1000));
      await attachments.update({ id: fetched.id }, { storageKey });
      expect(await onDisk(storageKey)).toBe(true);

      expect(await conversations.removeRemote(uri, elsewhere.id)).toBe(true);

      expect(await attachments.countBy({ messageId: result.message.id })).toBe(
        0,
      );
      expect(await onDisk(storageKey)).toBe(false);
      expect(
        await codeOf(
          conversations.attachment(result.conversation.id, fetched.id, b.id),
        ),
      ).toBe('404 ATTACHMENT_NOT_FOUND');
    });

    it('keeps this server`s copy of a file from another server once', async () => {
      const b = await person();
      const elsewhere = await remotePerson();
      await befriend(b, elsewhere);
      const result = await deliver(b, elsewhere, {
        attachments: [{ id: randomUUID(), size: 1000 }],
      });
      if (result.outcome !== 'stored') throw new Error(result.outcome);
      const { id } = await db
        .getRepository(MessageAttachment)
        .findOneByOrFail({ messageId: result.message.id });
      const first = `e2ee/${randomBytes(32).toString('hex')}`;
      const second = `e2ee/${randomBytes(32).toString('hex')}`;

      expect(await conversations.keepFetched(id, first)).toBe(true);
      // Another request fetched it too: its copy is one too many.
      expect(await conversations.keepFetched(id, second)).toBe(false);
      expect(await conversations.keepFetched(newId(), second)).toBe(false);

      const file = await conversations.attachment(
        result.conversation.id,
        id,
        b.id,
      );
      expect(file.storageKey).toBe(first);
    });

    it('a repeated client id takes no file', async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const one = await uploaded(id, a);
      const later = await uploaded(id, a);
      const clientId = randomUUID();

      const first = await say(id, a, keyId, { clientId, attachmentIds: [one] });
      const again = await say(id, a, keyId, {
        clientId,
        attachmentIds: [one, later],
      });

      expect(again.created).toBe(false);
      expect(again.message.id).toBe(first.message.id);
      expect(await messageOf(one)).toBe(first.message.id);
      expect(await messageOf(later)).toBeNull();
    });
  });

  describe('retention', () => {
    const DEFAULT = 129_600; // DEFAULT_MESSAGE_RETENTION unset: 90d
    const WEEK = 10_080;
    const MINUTE = 60_000;

    const retentionOf = async (conversationId: string) =>
      (
        await db
          .getRepository(Conversation)
          .findOneByOrFail({ id: conversationId })
      ).messageRetentionMinutes;

    const chosenAtOf = async (conversationId: string) =>
      (
        await db
          .getRepository(Conversation)
          .findOneByOrFail({ id: conversationId })
      ).messageRetentionChosenAt;

    const setRetention = (conversationId: string, minutes: number | null) =>
      db
        .getRepository(Conversation)
        .update({ id: conversationId }, { messageRetentionMinutes: minutes });

    /** `at` is within a few seconds of `now() + minutes`. */
    const expectExpiry = (at: Date | null, from: number, minutes: number) => {
      expect(at).not.toBeNull();
      const ms = (at as Date).getTime() - (from + minutes * MINUTE);
      expect(Math.abs(ms)).toBeLessThan(5_000);
    };

    const friendsChat = async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      return { a, b, ...(await chat(a, b)) };
    };

    it('gives a new conversation the default, opened here or from elsewhere', async () => {
      const { id } = await friendsChat();
      expect(await retentionOf(id)).toBe(DEFAULT);

      const remote = await remotePerson();
      const local = await person();
      const delivered = await deliver(local, remote);
      if (delivered.outcome !== 'stored') throw new Error('not stored');
      expect(delivered.conversation.messageRetentionMinutes).toBe(DEFAULT);
    });

    it('expires a message by its conversation’s retention, or never when off', async () => {
      const { a, id, keyId } = await friendsChat();
      await setRetention(id, 60);
      const from = app.get(Clock).now();
      const timed = await say(id, a, keyId);
      expectExpiry(timed.message.expiresAt, from, 60);
      expect(timed.message.retentionMinutes).toBeNull();

      await setRetention(id, null);
      const kept = await say(id, a, keyId);
      expect(kept.message.expiresAt).toBeNull();
    });

    it('changes the retention with a message, which expires by it, as do the next', async () => {
      const { a, b, id, keyId } = await friendsChat();
      const record = vi.spyOn(app.get(ActivityLog), 'record');
      const from = app.get(Clock).now();

      const change = await say(id, a, keyId, { retentionMinutes: WEEK });

      expect(await retentionOf(id)).toBe(WEEK);
      expect(change.message.retentionMinutes).toBe(WEEK);
      expectExpiry(change.message.expiresAt, from, WEEK);
      expectExpiry((await say(id, b, keyId)).message.expiresAt, from, WEEK);
      expect(record).toHaveBeenCalledWith('conversation.retention_changed', {
        actorId: a.id,
        conversationId: id,
        messageId: change.message.id,
      });
      record.mockRestore();
    });

    it('turns deleting off with 0: the change and what follows are kept', async () => {
      const { a, id, keyId } = await friendsChat();
      const change = await say(id, a, keyId, { retentionMinutes: 0 });
      expect(await retentionOf(id)).toBeNull();
      expect(change.message).toMatchObject({
        retentionMinutes: 0,
        expiresAt: null,
      });
      expect((await say(id, a, keyId)).message.expiresAt).toBeNull();
    });

    it('refuses a change in a request of the sender’s own; an answer may carry one', async () => {
      const a = await person();
      const b = await person();
      const { id, keyId } = await chat(a, b);
      expect(await codeOf(say(id, a, keyId, { retentionMinutes: WEEK }))).toBe(
        '403 CHAT_RETENTION_REQUEST',
      );
      expect(await retentionOf(id)).toBe(DEFAULT);

      await say(id, a, keyId);
      await say(id, b, keyId, { retentionMinutes: WEEK });
      expect(await retentionOf(id)).toBe(WEEK);
    });

    it('changes nothing with a change the other person doesn’t get', async () => {
      const { a, b, id, keyId } = await friendsChat();
      await block(b, a);
      const change = await say(id, a, keyId, { retentionMinutes: WEEK });
      expect(change.message.undelivered).toBe(true);
      expect(change.message.retentionMinutes).toBe(WEEK);
      expect(await retentionOf(id)).toBe(DEFAULT);
    });

    it('changes nothing when a send is repeated with another value', async () => {
      const { a, id, keyId } = await friendsChat();
      const clientId = randomUUID();
      await say(id, a, keyId, { clientId, retentionMinutes: WEEK });
      const again = await say(id, a, keyId, { clientId, retentionMinutes: 0 });
      expect(again.created).toBe(false);
      expect(again.message.retentionMinutes).toBe(WEEK);
      expect(await retentionOf(id)).toBe(WEEK);
    });

    it('takes a change from another server in a chat, not in a request', async () => {
      const remote = await remotePerson();
      const friend = await person();
      await befriend(friend, remote);
      const from = app.get(Clock).now();
      const chosenAt = new Date(from - MINUTE);
      const taken = await deliver(friend, remote, {
        retentionMinutes: 30,
        chatRetention: { minutes: 30, chosenAt },
      });
      if (taken.outcome !== 'stored') throw new Error('not stored');
      expect(await retentionOf(taken.conversation.id)).toBe(30);
      expect(await chosenAtOf(taken.conversation.id)).toEqual(chosenAt);
      expect(taken.message.retentionMinutes).toBe(30);
      expectExpiry(taken.message.expiresAt, from, 30);

      const stranger = await person();
      const asked = await deliver(stranger, await remotePerson(), {
        retentionMinutes: 30,
        chatRetention: { minutes: 30, chosenAt },
      });
      if (asked.outcome !== 'stored') throw new Error('not stored');
      expect(await retentionOf(asked.conversation.id)).toBe(DEFAULT);
      expect(asked.message.retentionMinutes).toBeNull();
    });

    it('keeps the newest choice: a change that comes late only adds its line', async () => {
      const remote = await remotePerson();
      const friend = await person();
      await befriend(friend, remote);
      const now = app.get(Clock).now();
      const off = await deliver(friend, remote, {
        retentionMinutes: 0,
        chatRetention: { minutes: 0, chosenAt: new Date(now - MINUTE) },
      });
      if (off.outcome !== 'stored') throw new Error('not stored');

      const late = await deliver(friend, remote, {
        retentionMinutes: 1440,
        chatRetention: { minutes: 1440, chosenAt: new Date(now - 2 * MINUTE) },
      });
      if (late.outcome !== 'stored') throw new Error('not stored');
      expect(await retentionOf(off.conversation.id)).toBeNull();
      expect(late.message.retentionMinutes).toBe(1440);
      expect(late.message.expiresAt).toBeNull();
    });

    it('takes the chat’s value from any message that says a newer one', async () => {
      const remote = await remotePerson();
      const friend = await person();
      await befriend(friend, remote);
      const from = app.get(Clock).now();
      const chosenAt = new Date(from - MINUTE);
      const plain = await deliver(friend, remote, {
        chatRetention: { minutes: 30, chosenAt },
      });
      if (plain.outcome !== 'stored') throw new Error('not stored');
      expect(await retentionOf(plain.conversation.id)).toBe(30);
      expect(plain.message.retentionMinutes).toBeNull();
      expectExpiry(plain.message.expiresAt, from, 30);

      // The same choice again, or one as old, changes nothing.
      await setRetention(plain.conversation.id, WEEK);
      await deliver(friend, remote, {
        chatRetention: { minutes: 30, chosenAt },
      });
      expect(await retentionOf(plain.conversation.id)).toBe(WEEK);
    });

    it('takes a newer value told without a message, in a chat only', async () => {
      const remote = await remotePerson();
      const friend = await person();
      await befriend(friend, remote);
      const first = await deliver(friend, remote);
      if (first.outcome !== 'stored') throw new Error('not stored');
      const id = first.conversation.id;
      const now = app.get(Clock).now();

      await conversations.adoptRetention(id, {
        minutes: 30,
        chosenAt: new Date(now - MINUTE),
      });
      expect(await retentionOf(id)).toBe(30);
      await conversations.adoptRetention(id, {
        minutes: 0,
        chosenAt: new Date(now - 2 * MINUTE),
      });
      expect(await retentionOf(id)).toBe(30);

      const stranger = await person();
      const asked = await deliver(stranger, await remotePerson());
      if (asked.outcome !== 'stored') throw new Error('not stored');
      await conversations.adoptRetention(asked.conversation.id, {
        minutes: 30,
        chosenAt: new Date(now),
      });
      expect(await retentionOf(asked.conversation.id)).toBe(DEFAULT);
    });

    it('remembers when a change sent here was chosen, to tell it again', async () => {
      const { id, a, keyId } = await friendsChat();
      expect(await conversations.chosenRetention(id)).toBeNull();
      const from = app.get(Clock).now();
      await say(id, a, keyId, { retentionMinutes: WEEK });
      const chosen = await conversations.chosenRetention(id);
      expect(chosen?.minutes).toBe(WEEK);
      expect(Math.abs((chosen?.chosenAt.getTime() ?? 0) - from)).toBeLessThan(
        5_000,
      );
    });
  });

  describe('retention cleanup', () => {
    const past = () => new Date(Date.now() - 1_000);

    // The job's own minute could delete the rows these tests count.
    beforeAll(async () => {
      await app
        .get(SchedulerRegistry)
        .getCronJob('message-retention-cleanup')
        .stop();
    });

    /** Whether the media disk has the file. */
    const onDisk = (storageKey: string) =>
      access(
        join(
          resolve(
            app
              .get<ConfigService<Env, true>>(ConfigService)
              .get('MEDIA_DIR', { infer: true }),
          ),
          storageKey,
        ),
      ).then(
        () => true,
        () => false,
      );

    const expire = (ids: string[]) =>
      db.getRepository(Message).update(ids, { expiresAt: past() });

    /** `count` expired rows in a new chat, written straight to the table. */
    const expiredRows = async (count: number) => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const rows = Array.from({ length: count }, () => {
        const messageId = newId();
        return {
          id: messageId,
          conversationId: id,
          senderActorId: a.id,
          clientId: randomUUID(),
          keyId,
          ciphertext: ciphertext(),
          uri: `https://local.example/e2ee/messages/${messageId}`,
          expiresAt: past(),
        };
      });
      await db.getRepository(Message).insert(rows);
      return rows.map((row) => row.id);
    };

    it('deletes what expired, files too, and leaves the rest', async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const upload = await conversations.upload(
        id,
        a,
        Buffer.concat([Buffer.from(FILE_MAGIC_HEX, 'hex'), randomBytes(64)]),
      );
      const withFile = await say(id, a, keyId, {
        attachmentIds: [upload.id],
      });
      const later = await say(id, a, keyId);
      const kept = await say(id, a, keyId);
      await db
        .getRepository(Message)
        .update(kept.message.id, { expiresAt: null });
      const taken = await say(id, a, keyId);
      await conversations.remove(id, taken.message.id, a);
      await block(b, a);
      const unseen = await say(id, a, keyId);
      await expire([withFile.message.id, taken.message.id, unseen.message.id]);
      expect(await onDisk(upload.storageKey!)).toBe(true);

      expect(await app.get(MessageRetentionCleanup).run()).toBe(3);

      const left = await db
        .getRepository(Message)
        .findBy({ conversationId: id });
      expect(left.map((row) => row.id).sort()).toEqual(
        [later.message.id, kept.message.id].sort(),
      );
      expect(
        await db.getRepository(MessageAttachment).existsBy({ id: upload.id }),
      ).toBe(false);
      expect(await onDisk(upload.storageKey!)).toBe(false);
    });

    it('points each person at the newest message left that they see, or at none', async () => {
      const a = await person();
      const b = await person();
      await befriend(a, b);
      const { id, keyId } = await chat(a, b);
      const first = await say(id, a, keyId);
      await db
        .getRepository(Message)
        .update(first.message.id, { expiresAt: null });
      const second = await say(id, b, keyId);
      await block(b, a);
      // Seen by its sender alone.
      const unseen = await say(id, a, keyId);
      await expire([unseen.message.id]);
      const lastOf = async (actor: Actor) =>
        (
          await db
            .getRepository(ConversationParticipant)
            .findOneByOrFail({ conversationId: id, actorId: actor.id })
        ).lastMessageId;
      expect(await lastOf(a)).toBe(unseen.message.id);
      expect(await lastOf(b)).toBe(second.message.id);

      await app.get(MessageRetentionCleanup).run();
      expect(await lastOf(a)).toBe(second.message.id);
      expect(await lastOf(b)).toBe(second.message.id);

      await expire([first.message.id, second.message.id]);
      await app.get(MessageRetentionCleanup).run();
      expect(await lastOf(a)).toBeNull();
      expect(await lastOf(b)).toBeNull();
    });

    it('works through many in batches', async () => {
      const ids = await expiredRows(250);
      expect(await app.get(MessageRetentionCleanup).run()).toBe(250);
      expect(await db.getRepository(Message).countBy({ id: In(ids) })).toBe(0);
    });

    it('two runs at once share the work', async () => {
      await expiredRows(150);
      const cleanup = app.get(MessageRetentionCleanup);
      const [one, two] = await Promise.all([cleanup.run(), cleanup.run()]);
      expect(one + two).toBe(150);
    });
  });
});
