import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Outbox } from '@nestjs/outbox';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActivityLog } from '../common/activity-log.js';
import { Clock } from '../common/clock.js';
import { newId } from '../common/ids.js';
import { E2eeAccounts } from '../e2ee/e2ee-accounts.service.js';
import { keyVersionStale, setupRequired } from '../e2ee/e2ee.errors.js';
import {
  messageReacted,
  messageUnreacted,
} from '../federation/federation-outbox.js';
import { UndoneLike } from '../federation/undone-like.entity.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { Block } from './block.entity.js';
import { ConversationKey } from './conversation-key.entity.js';
import {
  chatKeyUnknown,
  messageNotFound,
  reactionRefused,
} from './conversation.errors.js';
import { MESSAGE_EVENTS } from './conversation.events.js';
import {
  ConversationsService,
  otherOf,
  wrappedToCurrent,
} from './conversations.service.js';
import { MessageReactionRemoval } from './message-reaction-removal.entity.js';
import { MessageReaction } from './message-reaction.entity.js';
import { Message } from './message.entity.js';

/** A reaction as stored, with who gave it. */
export interface StoredReaction {
  messageId: string;
  actorId: string;
  /** Who reacted, as their actor URI: part of what its ciphertext is bound to. */
  actorUri: string;
  keyId: string;
  ciphertext: Buffer;
  publishedAt: Date;
}

/**
 * Reactions to encrypted messages: one emoji per person and message,
 * encrypted on the device. The server knows who reacted to which message
 * and when, never with what. A reaction counts as nothing unread and is
 * pushed to nobody; the open tabs of the two hear of it.
 */
@Injectable()
export class MessageReactionsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly conversations: ConversationsService,
    private readonly accounts: E2eeAccounts,
    private readonly urls: InstanceUrls,
    private readonly clock: Clock,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
    private readonly outbox: Outbox<EntityManager>,
  ) {}

  /**
   * `reactor` reacts to the message, or changes their reaction: in a chat
   * both people took up, under a chat key of it wrapped to both people's
   * keys of now. Someone the other person blocked still sees their own
   * reaction; the other person never does. One they saw before the block,
   * changed during it, is taken back for them.
   */
  async react(
    conversationId: string,
    messageId: string,
    reactor: Actor,
    input: { keyId: string; ciphertext: Buffer },
  ): Promise<StoredReaction[]> {
    let recorded = false;
    const told = await this.db.transaction(async (manager) => {
      const { conversation, local } = await this.conversations.lockFor(
        manager,
        conversationId,
        reactor.id,
      );
      const message = await this.visibleMessage(
        manager,
        conversationId,
        messageId,
        reactor.id,
      );
      const otherId = otherOf(conversation, reactor.id);
      const versions = await this.accounts.currentVersions(
        [reactor.id, otherId],
        manager,
      );
      if (!versions.has(reactor.id)) throw setupRequired();
      const key = await manager.findOneBy(ConversationKey, {
        id: input.keyId,
        conversationId,
      });
      if (!key) throw chatKeyUnknown();
      if (!wrappedToCurrent(key, conversation, versions))
        throw keyVersionStale();
      const blocks = await manager.findBy(Block, [
        { blockerActorId: reactor.id, blockedActorId: otherId },
        { blockerActorId: otherId, blockedActorId: reactor.id },
      ]);
      if (
        conversation.acceptedAt === null ||
        blocks.some((block) => block.blockerActorId === reactor.id)
      )
        throw reactionRefused();
      // Kept from the other person: so is a reaction to it, even after
      // the block that kept it is lifted.
      const undelivered =
        message.undelivered ||
        blocks.some((block) => block.blockerActorId === otherId);

      // The reaction it replaces, if the other person saw that one.
      const replaced = await manager.findOne(MessageReaction, {
        select: { uri: true, undelivered: true },
        where: { messageId, actorId: reactor.id },
      });
      const takenFromThem = undelivered && replaced?.undelivered === false;

      const id = newId();
      await manager
        .createQueryBuilder()
        .insert()
        .into(MessageReaction)
        .values({
          messageId,
          actorId: reactor.id,
          id,
          keyId: input.keyId,
          ciphertext: input.ciphertext,
          uri: this.urls.messageReaction(id),
          undelivered,
          publishedAt: new Date(this.clock.now()),
        })
        .orUpdate(
          ['id', 'key_id', 'ciphertext', 'uri', 'undelivered', 'published_at'],
          ['message_id', 'actor_id'],
        )
        .execute();
      // Last: recording it locks the conversation's key until the commit.
      if (!undelivered && !local.has(otherId)) {
        await this.outbox.add(
          manager,
          messageReacted({ conversationId, messageId, actorId: reactor.id }),
        );
        recorded = true;
      }
      // Changed while the other person blocks the reactor: the one they saw
      // is taken back for them, as a message deleted then would be, and
      // the new one is the reactor's alone.
      if (takenFromThem && !local.has(otherId)) {
        await this.outbox.add(
          manager,
          messageUnreacted({
            conversationId,
            messageUri: message.uri,
            actorId: reactor.id,
            uri: replaced.uri,
            at: new Date(this.clock.now()).toISOString(),
          }),
        );
        recorded = true;
      }
      return [
        reactor.id,
        ...(!undelivered || takenFromThem ? [otherId] : []),
      ].filter((actorId) => local.has(actorId));
    });
    if (recorded) this.outbox.notify();
    this.activity.record('message.reacted', {
      actorId: reactor.id,
      conversationId,
      messageId,
    });
    this.tell(told, conversationId, messageId);
    return this.list(conversationId, messageId, reactor.id);
  }

  /** Takes `reactor`'s reaction back; none to take back changes nothing. */
  async unreact(
    conversationId: string,
    messageId: string,
    reactor: Actor,
  ): Promise<StoredReaction[]> {
    let recorded = false;
    const told = await this.db.transaction(async (manager) => {
      const { conversation, local } = await this.conversations.lockFor(
        manager,
        conversationId,
        reactor.id,
      );
      const message = await this.visibleMessage(
        manager,
        conversationId,
        messageId,
        reactor.id,
      );
      const { raw } = await manager
        .createQueryBuilder()
        .delete()
        .from(MessageReaction)
        .where({ messageId, actorId: reactor.id })
        .returning('undelivered, uri')
        .execute();
      const [row] = raw as { undelivered: boolean; uri: string }[];
      if (!row) return null;
      const otherId = otherOf(conversation, reactor.id);
      if (!row.undelivered && !local.has(otherId)) {
        await this.outbox.add(
          manager,
          messageUnreacted({
            conversationId,
            messageUri: message.uri,
            actorId: reactor.id,
            uri: row.uri,
            at: new Date(this.clock.now()).toISOString(),
          }),
        );
        recorded = true;
      }
      return [reactor.id, ...(row.undelivered ? [] : [otherId])].filter(
        (actorId) => local.has(actorId),
      );
    });
    if (recorded) this.outbox.notify();
    if (told) {
      this.activity.record('message.unreacted', {
        actorId: reactor.id,
        conversationId,
        messageId,
      });
      this.tell(told, conversationId, messageId);
    }
    return this.list(conversationId, messageId, reactor.id);
  }

  /** The reactions to a message that `viewerActorId`, one of the two, sees. */
  async list(
    conversationId: string,
    messageId: string,
    viewerActorId: string,
  ): Promise<StoredReaction[]> {
    await this.conversations.find(conversationId, viewerActorId);
    await this.visibleMessage(
      this.db.manager,
      conversationId,
      messageId,
      viewerActorId,
      false,
    );
    return (
      (await this.ofMessages([messageId], viewerActorId)).get(messageId) ?? []
    );
  }

  /**
   * The reactions to each of the messages that `viewerActorId` sees, oldest
   * first: what was not delivered is its reactor's alone.
   */
  async ofMessages(
    messageIds: readonly string[],
    viewerActorId: string,
  ): Promise<Map<string, StoredReaction[]>> {
    const byMessage = new Map<string, StoredReaction[]>();
    if (messageIds.length === 0) return byMessage;
    const rows = await this.db
      .getRepository(MessageReaction)
      .createQueryBuilder('r')
      .innerJoin('r.actor', 'actor')
      .select([
        'r.messageId AS "messageId"',
        'r.actorId AS "actorId"',
        'actor.uri AS "actorUri"',
        'r.keyId AS "keyId"',
        'r.ciphertext AS "ciphertext"',
        'r.publishedAt AS "publishedAt"',
      ])
      .where({ messageId: In([...new Set(messageIds)]) })
      .andWhere('(r.actor_id = :viewer OR NOT r.undelivered)', {
        viewer: viewerActorId,
      })
      .orderBy('r.published_at', 'ASC')
      .getRawMany<StoredReaction>();
    for (const row of rows) {
      const list = byMessage.get(row.messageId) ?? [];
      list.push(row);
      byMessage.set(row.messageId, list);
    }
    return byMessage;
  }

  /**
   * A reaction another server delivered: `reactor`, a person there, on a
   * message stored here (`messageUri`). Kept when `reactor` is the other
   * person of its conversation, which both took up, with no block between
   * them, on a message that is not deleted and that they see; and only
   * when it is newer than the reaction of theirs kept already.
   */
  async receive(input: {
    messageUri: string;
    reactor: Actor;
    uri: string;
    publishedAt: Date | null;
    keyId: string;
    ciphertext: Buffer;
  }): Promise<'stored' | 'stale' | 'dropped'> {
    const { reactor, publishedAt } = input;
    if (publishedAt === null || reactor.domain === null) return 'dropped';
    const outcome = await this.db
      .transaction(async (manager) => {
        // An Undo of it handled first, while this waited to be tried again.
        await lockReaction(manager, input.uri);
        if (
          await manager.existsBy(UndoneLike, {
            uri: input.uri,
            actorUri: reactor.uri,
          })
        )
          return null;
        const message = await manager
          .getRepository(Message)
          .createQueryBuilder('m')
          .where({ uri: input.messageUri })
          .andWhere('m.deleted_at IS NULL')
          .setLock('pessimistic_read')
          .getOne();
        if (
          !message ||
          (message.undelivered && message.senderActorId !== reactor.id)
        )
          return null;
        const conversation = await this.conversations.byId(
          message.conversationId,
        );
        if (
          !conversation?.acceptedAt ||
          ![conversation.actorLowId, conversation.actorHighId].includes(
            reactor.id,
          )
        )
          return null;
        const otherId = otherOf(conversation, reactor.id);
        if (
          await manager.existsBy(Block, [
            { blockerActorId: reactor.id, blockedActorId: otherId },
            { blockerActorId: otherId, blockedActorId: reactor.id },
          ])
        )
          return null;
        // Taken back by an Undo no earlier than it was given: it stays out.
        await lockReaction(manager, reactorKey(message.id, reactor.id));
        const removal = await manager.findOneBy(MessageReactionRemoval, {
          messageId: message.id,
          actorId: reactor.id,
        });
        if (removal && publishedAt <= removal.removedBefore) return null;
        const rows = (await manager.query(
          `INSERT INTO message_reactions
           (message_id, actor_id, id, key_id, ciphertext, uri, undelivered, published_at)
         VALUES ($1, $2, $3, $4, $5, $6, false, $7)
         ON CONFLICT (message_id, actor_id) DO UPDATE SET
           id = EXCLUDED.id, key_id = EXCLUDED.key_id,
           ciphertext = EXCLUDED.ciphertext, uri = EXCLUDED.uri,
           undelivered = false, published_at = EXCLUDED.published_at
         WHERE message_reactions.published_at <= EXCLUDED.published_at
           AND NOT EXISTS (
             SELECT 1 FROM message_reactions other
              WHERE other.uri = EXCLUDED.uri
                AND (other.message_id, other.actor_id) <> (EXCLUDED.message_id, EXCLUDED.actor_id))
         RETURNING message_id`,
          [
            message.id,
            reactor.id,
            newId(),
            input.keyId,
            input.ciphertext,
            input.uri,
            publishedAt,
          ],
        )) as unknown[];
        return {
          stored: rows.length > 0,
          conversationId: message.conversationId,
          messageId: message.id,
          otherId,
        };
      })
      .catch((error: unknown) => {
        // Its id is another reaction's already: not this one to keep.
        if ((error as { code?: string }).code === '23505') return null;
        throw error;
      });
    if (!outcome) return 'dropped';
    if (!outcome.stored) return 'stale';
    this.activity.record('federation.message_reacted', {
      actorId: reactor.id,
      conversationId: outcome.conversationId,
      messageId: outcome.messageId,
    });
    this.tell([outcome.otherId], outcome.conversationId, outcome.messageId);
    return 'stored';
  }

  /**
   * Another server says `actorUri` took back their reaction to `message`:
   * the one with the id `uri`, or any of theirs given no later than
   * `before`. The Undo is remembered (`UndoneLike`), so the reaction it
   * names stays out when it is handled after it. Whether there was one to
   * take back.
   */
  async removeRemote(input: {
    message: Message;
    actorUri: string;
    reactor: Actor | null;
    uri: string;
    before: Date | null;
  }): Promise<boolean> {
    const { message, reactor } = input;
    const affected = await this.db.transaction(async (manager) => {
      await lockReaction(manager, input.uri);
      await manager
        .createQueryBuilder()
        .insert()
        .into(UndoneLike)
        .values({ uri: input.uri, actorUri: input.actorUri })
        .orIgnore()
        .execute();
      if (!reactor) return 0;
      await lockReaction(manager, reactorKey(message.id, reactor.id));
      // Remembered, so a reaction of theirs from before it that comes
      // late, tried again, stays out too.
      if (input.before)
        await manager.query(
          `INSERT INTO message_reaction_removals (message_id, actor_id, removed_before)
           VALUES ($1, $2, $3)
           ON CONFLICT (message_id, actor_id) DO UPDATE SET
             removed_before = GREATEST(message_reaction_removals.removed_before, EXCLUDED.removed_before)`,
          [message.id, reactor.id, input.before],
        );
      const builder = manager
        .createQueryBuilder()
        .delete()
        .from(MessageReaction)
        .where({ messageId: message.id, actorId: reactor.id });
      if (input.before)
        builder.andWhere('(uri = :uri OR published_at <= :before)', {
          uri: input.uri,
          before: input.before,
        });
      else builder.andWhere('uri = :uri', { uri: input.uri });
      return (await builder.execute()).affected ?? 0;
    });
    if (!affected || !reactor) return false;
    const conversation = await this.conversations.byId(message.conversationId);
    this.activity.record('federation.message_unreacted', {
      actorId: reactor.id,
      conversationId: message.conversationId,
      messageId: message.id,
    });
    if (conversation)
      this.tell(
        [otherOf(conversation, reactor.id)],
        message.conversationId,
        message.id,
      );
    return true;
  }

  /**
   * What federation sends of a local person's reaction when its turn
   * comes: the reaction as stored then, and its message's id between
   * servers; nothing when it is gone, not delivered, or its message is
   * gone or was not delivered.
   */
  async forDelivery(
    messageId: string,
    actorId: string,
  ): Promise<{ reaction: MessageReaction; messageUri: string } | null> {
    const reaction = await this.db
      .getRepository(MessageReaction)
      .findOneBy({ messageId, actorId, undelivered: false });
    if (!reaction) return null;
    const message = await this.db
      .getRepository(Message)
      .findOneBy({ id: messageId });
    if (!message || message.deletedAt || message.undelivered) return null;
    return { reaction, messageUri: message.uri };
  }

  /** A message of the conversation that is not deleted and that `viewerActorId` sees; a 404 otherwise. */
  private async visibleMessage(
    manager: EntityManager,
    conversationId: string,
    messageId: string,
    viewerActorId: string,
    /** Hold it until the transaction ends: a deletion meanwhile waits. */
    lock = true,
  ): Promise<Message> {
    const query = manager
      .getRepository(Message)
      .createQueryBuilder('m')
      .where({ id: messageId, conversationId })
      .andWhere('m.deleted_at IS NULL')
      .andWhere('(m.sender_actor_id = :viewer OR NOT m.undelivered)', {
        viewer: viewerActorId,
      });
    // A deletion that waits takes this reaction with the others.
    if (lock) query.setLock('pessimistic_read');
    const message = await query.getOne();
    if (!message) throw messageNotFound();
    return message;
  }

  private tell(
    actorIds: readonly string[],
    conversationId: string,
    messageId: string,
  ): void {
    for (const actorId of actorIds)
      this.events.emit(MESSAGE_EVENTS.reacted, {
        conversationId,
        messageId,
        actorId,
      });
  }
}

/** What `lockReaction()` holds for one person's reactions to one message. */
const reactorKey = (messageId: string, actorId: string) =>
  `message-reactor:${messageId}:${actorId}`;

/**
 * Holds a reaction's id until the transaction ends: its EmojiReact and its
 * Undo, handled at once, take turns (the lock comments' reactions take).
 */
async function lockReaction(
  manager: EntityManager,
  uri: string,
): Promise<void> {
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    uri,
  ]);
}
