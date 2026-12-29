import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Outbox } from '@nestjs/outbox';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In, IsNull, Not } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { Clock } from '../common/clock.js';
import { newId, newIdAfter } from '../common/ids.js';
import type { Env } from '../config/env.schema.js';
import { E2eeAccounts } from '../e2ee/e2ee-accounts.service.js';
import {
  FILE_MAGIC_HEX,
  MAX_ATTACHMENT_BYTES,
  MIN_ATTACHMENT_BYTES,
} from '../e2ee/e2ee-sizes.js';
import {
  keyVersionStale,
  notAvailable,
  setupRequired,
} from '../e2ee/e2ee.errors.js';
import type { EnvelopeInput } from '../e2ee/e2ee.schemas.js';
import {
  conversationAccepted,
  messageDeleted,
  messageSent,
} from '../federation/federation-outbox.js';
import { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { FollowsService } from '../follows/follows.service.js';
import {
  INVITED_ELSEWHERE,
  INVITED_TO_GROUP,
  UNREAD_ELSEWHERE,
  UNREAD_IN_GROUP,
} from '../group-chats/group-unread.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { OpaqueFiles } from '../media/opaque-files.js';
import type { UnreadMessages } from '../messages/message.views.js';
import { Block } from './block.entity.js';
import { ConversationKey } from './conversation-key.entity.js';
import { MAX_ATTACHMENTS } from './conversation-options.js';
import { ConversationParticipant } from './conversation-participant.entity.js';
import {
  type ConversationState,
  receiveDecision,
  sendDecision,
  stateFor,
} from './conversation-rules.js';
import { Conversation } from './conversation.entity.js';
import {
  attachmentInvalid,
  attachmentNotFound,
  attachmentTooLarge,
  blockSelf,
  chatKeyInvalid,
  chatKeyUnknown,
  conversationNotFound,
  conversationWithSelf,
  messageNotFound,
  notYoursToAnswer,
  retentionRequest,
  sendRefused,
  uploadInvalid,
} from './conversation.errors.js';
import { MESSAGE_EVENTS, type MessageEvents } from './conversation.events.js';
import { MessageAttachment } from './message-attachment.entity.js';
import { MessageReaction } from './message-reaction.entity.js';
import { Message } from './message.entity.js';
import { retentionOf } from './message-retention.js';

/** A conversation in one of a person's lists. */
export interface ConversationRow {
  conversation: Conversation;
  otherActorId: string;
  state: ConversationState;
  /** The viewer blocked the other person. */
  blockedByMe: boolean;
  /**
   * The newest message the viewer sees: what the lists sort by. Null in a
   * conversation that has none for them yet, which is in no list.
   */
  lastMessageId: string | null;
  lastMessageAt: Date | null;
  /** The other person's messages after the last one the viewer read. */
  unreadCount: number;
}

export interface SendInput {
  /** The sending device's id for it: the same one again stores nothing new. */
  clientId: string;
  keyId: string;
  ciphertext: Buffer;
  /** Files the sender uploaded for this conversation, each used once. */
  attachmentIds: string[];
  /**
   * A message that changes how long the conversation keeps messages:
   * the new retention in minutes, 0 to turn deleting off.
   */
  retentionMinutes?: number;
}

/** A message as another server delivered it, already checked to be from `sender`. */
export interface ReceiveInput {
  /** A person of this server. */
  recipient: Actor;
  sender: Actor;
  /** The message's permanent id on the sender's server. */
  uri: string;
  clientId: string;
  keyId: string;
  ciphertext: Buffer;
  /** Its files, by their ids on the sender's server, with their encrypted sizes. */
  attachments: { id: string; size: number }[];
  /** The retention it sets, in minutes (0: off), for a change of it: what its line says. */
  retentionMinutes?: number;
  /** The chat's retention on the sender's server, and when it was chosen there (absent: never). */
  chatRetention?: ChosenRetention;
}

/** A chat's retention in minutes (0: off), and when someone in it chose it. */
export interface ChosenRetention {
  minutes: number;
  chosenAt: Date;
}

export type ReceiveResult =
  | { outcome: 'stored'; message: Message; conversation: Conversation }
  // `dropped`: by the rules (a block, a declined request, a request over
  // its cap or with files). The sender's server is told of neither.
  | { outcome: 'duplicate' | 'dropped' };

/** Events to emit once the transaction that caused them has committed. */
type Pending = {
  [Name in keyof MessageEvents]: [Name, MessageEvents[Name]];
}[keyof MessageEvents][];

const FILE_MAGIC = Buffer.from(FILE_MAGIC_HEX, 'hex');

const pairOf = (actorId: string, otherActorId: string): [string, string] =>
  actorId < otherActorId ? [actorId, otherActorId] : [otherActorId, actorId];

export const otherOf = (conversation: Conversation, actorId: string): string =>
  conversation.actorLowId === actorId
    ? conversation.actorHighId
    : conversation.actorLowId;

/**
 * Whether a chat key is wrapped to the key version each of the two people
 * has now (`versions`, by actor id). Of its two wraps, the creator's is the
 * one that names them; the other is the other person's.
 */
export function wrappedToCurrent(
  key: ConversationKey,
  conversation: Conversation,
  versions: ReadonlyMap<string, number>,
): boolean {
  const otherId = otherOf(conversation, key.creatorActorId);
  return key.envelope.wraps.every(
    (wrap) =>
      wrap.keyVersion ===
      versions.get(
        wrap.member === key.envelope.creator ? key.creatorActorId : otherId,
      ),
  );
}

// Fragments of the list queries; `$1` is the viewer, `c` the conversation,
// `p` the viewer's own row of it.
const OTHER = `CASE WHEN c.actor_low_id = $1 THEN c.actor_high_id ELSE c.actor_low_id END`;
const BLOCKED_BY_VIEWER = `EXISTS (
  SELECT 1 FROM blocks b
  WHERE b.blocker_actor_id = $1 AND b.blocked_actor_id = ${OTHER})`;
/** Which states each list holds (`stateFor()`). */
const LISTS = {
  // Accepted, or the viewer's own request (also one that was declined).
  chats: `(c.accepted_at IS NOT NULL OR c.opened_by_actor_id = $1)`,
  // A request that waits for the viewer, not from someone they blocked.
  requests: `c.accepted_at IS NULL AND c.declined_at IS NULL
    AND c.opened_by_actor_id <> $1 AND NOT ${BLOCKED_BY_VIEWER}`,
} as const;
/** `u`: a message of the other person's the viewer got and hasn't read. */
const UNREAD = `u.conversation_id = c.id AND u.sender_actor_id <> $1
  AND NOT u.undelivered AND u.deleted_at IS NULL
  AND (p.last_read_message_id IS NULL OR u.id > p.last_read_message_id)`;

interface ListRow {
  id: string;
  actor_low_id: string;
  actor_high_id: string;
  opened_by_actor_id: string;
  accepted_at: Date | null;
  declined_at: Date | null;
  created_at: Date;
  message_retention_minutes: number | null;
  last_message_id: string | null;
  last_message_at: Date | null;
  blocked_by_me: boolean;
  unread_count: string;
}

/**
 * One change at a time to whether two people may write to each other,
 * until the transaction ends: a block, and a message from another server
 * that must come before it or see it. A number is locked: before their
 * first message there is no conversation row to lock.
 */
export async function lockPair(
  manager: EntityManager,
  actorLowId: string,
  actorHighId: string,
): Promise<void> {
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `conversation-pair:${actorLowId}:${actorHighId}`,
  ]);
}

/**
 * Conversations of two people and what is in them, as the server stores
 * it: ciphertext and chat key envelopes it can't open, and who may write
 * to whom (`conversation-rules.ts`).
 *
 * A change to a conversation's messages locks the conversation's row for
 * its transaction, so the rules are checked against what is stored, a
 * device's repeated send finds the first one, and each message gets an id
 * after the one before it: the id is the order, and the cursor of pages
 * and of catching up.
 *
 * What a person on another server must be told goes to the outbox in the
 * same transaction (src/federation/federation-outbox.ts). People of this
 * server are told by events after the commit (`conversation.events.ts`).
 *
 * A message's files are ciphertext in the media storage (`OpaqueFiles`),
 * one row each. A file is written before its row and deleted after its
 * row's deletion is committed, so a row never points at nothing.
 */
@Injectable()
export class ConversationsService {
  private readonly logger = new Logger(ConversationsService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly accounts: E2eeAccounts,
    private readonly actors: ActorsService,
    private readonly follows: FollowsService,
    private readonly urls: InstanceUrls,
    private readonly clock: Clock,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
    private readonly outbox: Outbox<EntityManager>,
    private readonly files: OpaqueFiles,
    private readonly config: ConfigService<Env, true>,
    private readonly blockedServers: FederationBlocks,
  ) {}

  /**
   * The conversation of `self`, a person of this server, with `other`,
   * made if there is none: accepted when the two are friends, a request
   * of `self`'s otherwise. Whether `other` blocked `self` changes nothing
   * here: a block is never told.
   */
  async open(
    self: Actor,
    other: Actor,
  ): Promise<{ conversation: Conversation; created: boolean }> {
    if (self.id === other.id) throw conversationWithSelf();
    const friends =
      (await this.follows.friendship(self.id, other.id)) === 'friends';
    const created = await this.db.transaction((manager) =>
      this.create(manager, { opener: self, other, accepted: friends }),
    );
    const conversation = await this.between(self.id, other.id);
    if (!conversation) throw conversationNotFound();
    if (created)
      this.activity.record('conversation.opened', {
        actorId: self.id,
        conversationId: conversation.id,
      });
    return { conversation, created };
  }

  /**
   * A conversation as `viewerActorId`, a person of this server in it, has
   * it. Anyone else is answered as if it didn't exist.
   */
  async find(
    conversationId: string,
    viewerActorId: string,
  ): Promise<{
    conversation: Conversation;
    other: Actor;
    participant: ConversationParticipant;
  }> {
    const participant = await this.db
      .getRepository(ConversationParticipant)
      .findOne({
        where: { conversationId, actorId: viewerActorId },
        relations: { conversation: true },
      });
    const conversation = participant?.conversation;
    if (!participant || !conversation) throw conversationNotFound();
    const other = await this.actors.findById(
      otherOf(conversation, viewerActorId),
    );
    if (!other) throw conversationNotFound();
    delete participant.conversation;
    return { conversation, other, participant };
  }

  /** A conversation by its id, whoever asks: for what sends it elsewhere. */
  byId(conversationId: string): Promise<Conversation | null> {
    return this.db
      .getRepository(Conversation)
      .findOneBy({ id: conversationId });
  }

  /** The conversation of the two, if there is one. */
  between(actorId: string, otherActorId: string): Promise<Conversation | null> {
    const [actorLowId, actorHighId] = pairOf(actorId, otherActorId);
    return this.db
      .getRepository(Conversation)
      .findOneBy({ actorLowId, actorHighId });
  }

  /**
   * Keeps a chat key envelope `creator`, a person of this server, made on
   * their device for this conversation. The server can't check what is
   * sealed in it, only that it says what it must: made by the caller under
   * their current keys, for the conversation's two people, each wrap for
   * the key version that person has now. The same key id again answers
   * what is stored.
   */
  async addKey(
    conversationId: string,
    creator: Actor,
    envelope: EnvelopeInput,
  ): Promise<{ key: ConversationKey; created: boolean }> {
    const { other } = await this.find(conversationId, creator.id);
    const keys = this.db.getRepository(ConversationKey);
    /** A key id is one conversation's: in another it is someone else's key. */
    const stored = async () => {
      const key = await keys.findOneBy({ id: envelope.keyId });
      if (key && key.conversationId !== conversationId) throw chatKeyInvalid();
      return key;
    };
    const existing = await stored();
    if (existing) return { key: existing, created: false };

    const own = await this.accounts.current(creator.id);
    if (!own) throw setupRequired();
    const members = [creator.uri, other.uri].sort();
    if (
      envelope.creator !== creator.uri ||
      envelope.creatorKeyVersion > own.keyVersion ||
      envelope.wraps[0].member !== members[0] ||
      envelope.wraps[1].member !== members[1]
    )
      throw chatKeyInvalid();
    // Made under keys the creator replaced on another device: this device
    // is told, and has the person open their messages with the new ones.
    if (envelope.creatorKeyVersion < own.keyVersion) throw keyVersionStale();
    const theirs = await this.accounts.current(other.id);
    if (!theirs) throw notAvailable();
    const versions = new Map([
      [creator.uri, own.keyVersion],
      [other.uri, theirs.keyVersion],
    ]);
    // Wrapped to keys someone has replaced: they could never open it.
    if (
      envelope.wraps.some(
        (wrap) => versions.get(wrap.member) !== wrap.keyVersion,
      )
    )
      throw keyVersionStale();

    const created = await this.insertKey(conversationId, creator.id, envelope);
    const key = await stored();
    if (!key) throw chatKeyInvalid();
    if (created) {
      this.activity.record('conversation.key_added', {
        actorId: creator.id,
        conversationId,
      });
      await this.tellOfKey(conversationId, key.id);
    }
    return { key, created };
  }

  /**
   * Keeps an envelope read from the server of `creator`, the person on
   * another server in this conversation. One that isn't theirs for these
   * two people is ignored (false); one already here stays as it is. Key
   * versions aren't compared: that server may know newer ones than this
   * one has read, and devices verify the envelope anyway.
   */
  async storeRemoteKey(
    conversation: Conversation,
    creator: Actor,
    envelope: EnvelopeInput,
  ): Promise<boolean> {
    if (
      creator.id !== conversation.actorLowId &&
      creator.id !== conversation.actorHighId
    )
      return false;
    const other = await this.actors.findById(otherOf(conversation, creator.id));
    if (!other) return false;
    const members = [creator.uri, other.uri].sort();
    if (
      envelope.creator !== creator.uri ||
      envelope.wraps[0].member !== members[0] ||
      envelope.wraps[1].member !== members[1]
    )
      return false;
    if (await this.insertKey(conversation.id, creator.id, envelope))
      await this.tellOfKey(conversation.id, envelope.keyId);
    return true;
  }

  /** The conversation's chat keys, oldest first. */
  keys(conversationId: string): Promise<ConversationKey[]> {
    return this.db.getRepository(ConversationKey).find({
      where: { conversationId },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
  }

  /** A chat key by its id, with its conversation. */
  async key(
    keyId: string,
  ): Promise<{ key: ConversationKey; conversation: Conversation } | null> {
    const key = await this.db.getRepository(ConversationKey).findOne({
      where: { id: keyId },
      relations: { conversation: true },
    });
    const conversation = key?.conversation;
    if (!key || !conversation) return null;
    delete key.conversation;
    return { key, conversation };
  }

  /** Whether `creatorActorId` made a chat key of the conversation under that version of their keys. */
  hasKeyUnder(
    conversationId: string,
    creatorActorId: string,
    creatorKeyVersion: number,
  ): Promise<boolean> {
    return this.db
      .getRepository(ConversationKey)
      .existsBy({ conversationId, creatorActorId, creatorKeyVersion });
  }

  /**
   * Key ids the conversation's messages and their reactions name that no
   * envelope here has: from another server either may arrive before its key.
   */
  async missingKeyIds(conversationId: string): Promise<string[]> {
    // Messages name keys, and so do reactions: one may be sealed under a
    // key no message of the chat names yet.
    const rows = await this.db.query<{ key_id: string }[]>(
      `SELECT key_id FROM (
         SELECT m.key_id FROM messages m
          WHERE m.conversation_id = $1 AND m.deleted_at IS NULL
         UNION
         SELECT r.key_id FROM message_reactions r
           JOIN messages m ON m.id = r.message_id
          WHERE m.conversation_id = $1 AND m.deleted_at IS NULL
       ) named
       WHERE NOT EXISTS (SELECT 1 FROM conversation_keys k WHERE k.id = named.key_id)
       ORDER BY key_id`,
      [conversationId],
    );
    return rows.map((row) => row.key_id);
  }

  /**
   * Stores a message `sender`, a person of this server, wrote in the
   * conversation, if the rules let them (`sendDecision()`); what they
   * refuse is never because of what the other person did. A message the
   * other person is not to get (they blocked the sender, or declined the
   * request) is stored for its sender alone, who is not told.
   *
   * A client id sent again answers the message it made the first time and
   * changes nothing, whatever else has changed since.
   */
  async send(
    conversationId: string,
    sender: Actor,
    input: SendInput,
  ): Promise<{ message: Message; created: boolean }> {
    const pending: Pending = [];
    let accepts = false;
    let recorded = false;
    let retentionChanged = false;

    const result = await this.db.transaction(async (manager) => {
      const { conversation, local } = await this.lockFor(
        manager,
        conversationId,
        sender.id,
      );

      const repeat = await manager.findOneBy(Message, {
        conversationId,
        senderActorId: sender.id,
        clientId: input.clientId,
      });
      if (repeat) return { message: repeat, created: false };

      const otherId = otherOf(conversation, sender.id);
      const versions = await this.accounts.currentVersions(
        [sender.id, otherId],
        manager,
      );
      if (!versions.has(sender.id)) throw setupRequired();
      const key = await manager.findOneBy(ConversationKey, {
        id: input.keyId,
        conversationId,
      });
      if (!key) throw chatKeyUnknown();
      // Under keys someone has replaced, the message would be unreadable to
      // them: the device is told, reads their record and makes a new key.
      if (!wrappedToCurrent(key, conversation, versions))
        throw keyVersionStale();

      const accepted = conversation.acceptedAt !== null;
      const senderOpened = conversation.openedByActorId === sender.id;
      const blocks = await manager.findBy(Block, [
        { blockerActorId: sender.id, blockedActorId: otherId },
        { blockerActorId: otherId, blockedActorId: sender.id },
      ]);
      // Only a request of the sender's own is counted.
      const sent =
        accepted || !senderOpened
          ? { total: 0, delivered: 0 }
          : await this.sentBy(manager, conversationId, sender.id);
      const decision = sendDecision({
        accepted,
        declined: conversation.declinedAt !== null,
        senderOpened,
        senderBlockedOther: blocks.some((b) => b.blockerActorId === sender.id),
        otherBlockedSender: blocks.some((b) => b.blockerActorId === otherId),
        senderMessageCount: sent.total,
        senderDeliveredCount: sent.delivered,
        hasAttachments: input.attachmentIds.length > 0,
      });
      if (!decision.allow) throw sendRefused(decision.reason);
      const change = input.retentionMinutes;
      // A request is the other person's to answer first, in what it keeps too.
      if (change !== undefined && !accepted && !decision.accepts)
        throw retentionRequest();
      // One the other person doesn't get changes nothing for them to see.
      retentionChanged = change !== undefined && decision.delivered;
      if (retentionChanged) {
        conversation.messageRetentionMinutes = retentionOf(change ?? 0);
        conversation.messageRetentionChosenAt = new Date(this.clock.now());
      }
      const files = input.attachmentIds;
      if (
        files.length > MAX_ATTACHMENTS ||
        new Set(files).size !== files.length
      )
        throw attachmentInvalid();

      const id = newIdAfter(await this.newestId(manager, conversationId));
      await manager.insert(Message, {
        id,
        conversationId,
        senderActorId: sender.id,
        clientId: input.clientId,
        keyId: input.keyId,
        ciphertext: input.ciphertext,
        uri: this.urls.message(id),
        undelivered: !decision.delivered,
        expiresAt: this.expiresAt(conversation.messageRetentionMinutes),
        retentionMinutes: change ?? null,
      });
      if (retentionChanged)
        await manager.update(
          Conversation,
          { id: conversationId },
          {
            messageRetentionMinutes: conversation.messageRetentionMinutes,
            messageRetentionChosenAt: conversation.messageRetentionChosenAt,
          },
        );
      if (files.length > 0) {
        // The sender's own uploads for this conversation, not in a message yet.
        const claimed = await manager
          .createQueryBuilder()
          .update(MessageAttachment)
          .set({ messageId: id })
          .where('id IN (:...files)', { files })
          .andWhere('conversation_id = :conversationId', { conversationId })
          .andWhere('uploader_actor_id = :uploader', { uploader: sender.id })
          .andWhere('message_id IS NULL AND storage_key IS NOT NULL')
          .execute();
        if (claimed.affected !== files.length) throw attachmentInvalid();
      }

      const otherIsLocal = local.has(otherId);
      const reached = decision.delivered ? [sender.id, otherId] : [sender.id];
      const told = reached.filter((actorId) => local.has(actorId));
      await this.moveLast(manager, conversationId, told, id);
      if (decision.accepts) {
        accepts = true;
        await this.markAccepted(manager, conversation, local, pending);
      }
      if (decision.raisesRequest && otherIsLocal)
        pending.push([
          MESSAGE_EVENTS.requested,
          {
            conversationId,
            messageId: id,
            actorId: otherId,
            senderActorId: sender.id,
          },
        ]);
      for (const actorId of told)
        pending.push([
          MESSAGE_EVENTS.created,
          {
            conversationId,
            messageId: id,
            actorId,
            senderActorId: sender.id,
            accepted: accepted || decision.accepts,
          },
        ]);

      const message = await manager.findOneByOrFail(Message, { id });
      // Last: recording it locks the conversation's key until the commit.
      if (decision.delivered && !otherIsLocal) {
        await this.outbox.add(
          manager,
          messageSent({ conversationId, messageId: id }),
        );
        recorded = true;
      }
      return { message, created: true };
    });

    if (recorded) this.outbox.notify();
    if (result.created) {
      const ids = { actorId: sender.id, conversationId };
      if (accepts) this.activity.record('conversation.accepted', ids);
      this.activity.record('message.sent', {
        ...ids,
        messageId: result.message.id,
      });
      if (retentionChanged)
        this.activity.record('conversation.retention_changed', {
          ...ids,
          messageId: result.message.id,
        });
    }
    this.emit(pending);
    return result;
  }

  /**
   * Stores a message another server delivered for a person of this one, if
   * the rules let it (`receiveDecision()`). A first message makes the
   * conversation: accepted when the two are friends, a request otherwise.
   * Its files stay on the sender's server until someone asks for one.
   */
  async receive(input: ReceiveInput): Promise<ReceiveResult> {
    const { recipient, sender, attachments } = input;
    if (recipient.domain !== null)
      throw new Error('receive() is for people of this server');
    if (
      recipient.id === sender.id ||
      attachments.length > MAX_ATTACHMENTS ||
      attachments.some(
        ({ size }) =>
          !Number.isInteger(size) || size < 0 || size > MAX_ATTACHMENT_BYTES,
      )
    )
      return { outcome: 'dropped' };
    // Read here: the transaction below then holds one connection only.
    // Friendship only matters for a conversation that isn't here yet.
    const friends =
      !(await this.between(recipient.id, sender.id)) &&
      (await this.follows.friendship(recipient.id, sender.id)) === 'friends';
    const hasAttachments = attachments.length > 0;
    const pending: Pending = [];
    const [actorLowId, actorHighId] = pairOf(recipient.id, sender.id);
    const pair = { actorLowId, actorHighId };

    const result = await this.db.transaction(
      async (manager): Promise<ReceiveResult> => {
        // First: a block being made meanwhile is either after this or seen.
        await lockPair(manager, actorLowId, actorHighId);
        // Pushed again, or found again by the catch-up.
        if (await manager.existsBy(Message, { uri: input.uri }))
          return { outcome: 'duplicate' };
        const recipientBlockedSender = await manager.existsBy(Block, {
          blockerActorId: recipient.id,
          blockedActorId: sender.id,
        });
        let conversation = await this.lock(manager, pair);
        if (!conversation) {
          // What is dropped anyway opens nothing. But for a block: the
          // conversation is made, empty and in no list, so that taking
          // the block back has one to mark (`unblock()`), and what was
          // sent meanwhile is moved past, not fetched.
          const first = receiveDecision({
            exists: false,
            accepted: friends,
            declined: false,
            senderOpened: true,
            recipientBlockedSender,
            senderMessageCount: 0,
            hasAttachments,
          });
          if (first === 'drop' && !recipientBlockedSender)
            return { outcome: 'dropped' };
          await this.create(manager, {
            opener: sender,
            other: recipient,
            accepted: friends,
          });
          conversation = await this.lock(manager, pair);
          if (!conversation) throw new Error('The conversation was not made');
        }
        const conversationId = conversation.id;
        const accepted = conversation.acceptedAt !== null;
        const senderOpened = conversation.openedByActorId === sender.id;
        const stored = accepted
          ? 0
          : (await this.sentBy(manager, conversationId, sender.id)).total;
        const decision = receiveDecision({
          exists: true,
          accepted,
          declined: conversation.declinedAt !== null,
          senderOpened,
          recipientBlockedSender,
          senderMessageCount: stored,
          hasAttachments,
        });
        if (decision === 'drop') return { outcome: 'dropped' };
        // Only in a chat: a request is the person here's to answer first.
        const inChat = accepted || decision === 'store_and_accept';
        const change = inChat ? (input.retentionMinutes ?? null) : null;
        // The newest choice wins, whatever order they come in: a change
        // that comes late adds its line and changes nothing.
        const chosen =
          inChat && isNewer(input.chatRetention, conversation)
            ? input.chatRetention
            : undefined;
        const retention = chosen
          ? retentionOf(chosen.minutes)
          : conversation.messageRetentionMinutes;

        const id = newIdAfter(await this.newestId(manager, conversationId));
        const inserted = await manager
          .createQueryBuilder()
          .insert()
          .into(Message)
          .values({
            id,
            conversationId,
            senderActorId: sender.id,
            clientId: input.clientId,
            keyId: input.keyId,
            ciphertext: input.ciphertext,
            uri: input.uri,
            undelivered: false,
            expiresAt: this.expiresAt(retention),
            retentionMinutes: change,
          })
          .orIgnore()
          .returning('id')
          .execute();
        // Stored meanwhile, or the sender's server reused a client id.
        if ((inserted.raw as unknown[]).length === 0)
          return { outcome: 'duplicate' };
        if (chosen) {
          await manager.update(
            Conversation,
            { id: conversationId },
            {
              messageRetentionMinutes: retention,
              messageRetentionChosenAt: chosen.chosenAt,
            },
          );
          conversation.messageRetentionMinutes = retention;
          conversation.messageRetentionChosenAt = chosen.chosenAt;
        }
        if (hasAttachments)
          await manager
            .createQueryBuilder()
            .insert()
            .into(MessageAttachment)
            .values(
              attachments.map((file) => ({
                id: newId(),
                conversationId,
                uploaderActorId: sender.id,
                messageId: id,
                storageKey: null,
                byteSize: file.size,
                remoteId: file.id,
              })),
            )
            // A file the conversation has already stays with its first message.
            .orIgnore()
            .execute();

        await this.moveLast(manager, conversationId, [recipient.id], id);
        const event = { conversationId, actorId: recipient.id };
        if (decision === 'store_and_accept') {
          const acceptedAt = new Date(this.clock.now());
          await manager.update(
            Conversation,
            { id: conversationId },
            { acceptedAt, declinedAt: null },
          );
          Object.assign(conversation, { acceptedAt, declinedAt: null });
          pending.push([MESSAGE_EVENTS.accepted, event]);
        }
        const message = { messageId: id, senderActorId: sender.id };
        // A request is told once, with its first message.
        if (!accepted && senderOpened && stored === 0)
          pending.push([MESSAGE_EVENTS.requested, { ...event, ...message }]);
        pending.push([
          MESSAGE_EVENTS.created,
          { ...event, ...message, accepted: conversation.acceptedAt !== null },
        ]);
        return {
          outcome: 'stored',
          message: await manager.findOneByOrFail(Message, { id }),
          conversation,
        };
      },
    );

    this.emit(pending);
    return result;
  }

  /**
   * `viewer`, a person of this server, accepts the request the other
   * person sent them, also one they declined before. One that is accepted
   * already is answered as it is, to either of the two; who asked can't
   * accept their own request.
   */
  async accept(conversationId: string, viewer: Actor): Promise<Conversation> {
    const pending: Pending = [];
    let recorded = false;
    const { conversation, changed } = await this.db.transaction(
      async (manager) => {
        const { conversation, local } = await this.lockFor(
          manager,
          conversationId,
          viewer.id,
        );
        if (conversation.acceptedAt) return { conversation, changed: false };
        if (conversation.openedByActorId === viewer.id)
          throw notYoursToAnswer();
        await this.markAccepted(manager, conversation, local, pending);
        // Last: recording it locks the conversation's key until the commit.
        if (!local.has(conversation.openedByActorId)) {
          await this.outbox.add(
            manager,
            conversationAccepted({ conversationId }),
          );
          recorded = true;
        }
        return { conversation, changed: true };
      },
    );
    if (recorded) this.outbox.notify();
    if (changed)
      this.activity.record('conversation.accepted', {
        actorId: viewer.id,
        conversationId,
      });
    this.emit(pending);
    return conversation;
  }

  /**
   * `viewer`, a person of this server, turns down the request the other
   * person sent them. The request and its messages are gone for them for
   * good; who asked is not told, and nothing they send later arrives.
   * Again changes nothing. An accepted conversation is not a request any
   * more, and nobody declines their own.
   */
  async decline(conversationId: string, viewer: Actor): Promise<void> {
    const declined = await this.db.transaction(async (manager) => {
      const { conversation, local } = await this.lockFor(
        manager,
        conversationId,
        viewer.id,
      );
      if (conversation.acceptedAt || conversation.openedByActorId === viewer.id)
        throw notYoursToAnswer();
      if (conversation.declinedAt) return false;
      await this.markDeclined(manager, conversation, viewer.id, local);
      return true;
    });
    if (declined)
      this.activity.record('conversation.declined', {
        actorId: viewer.id,
        conversationId,
      });
  }

  /**
   * The other person's server tells the chat's retention as it has it
   * (a catch-up page does, though no message in it is new): taken in a
   * chat if it was chosen later than the one here. Whether it was taken.
   */
  async adoptRetention(
    conversationId: string,
    told: ChosenRetention,
  ): Promise<boolean> {
    return this.db.transaction(async (manager) => {
      const conversation = await this.lock(manager, { id: conversationId });
      if (!conversation?.acceptedAt || !isNewer(told, conversation))
        return false;
      await manager.update(
        Conversation,
        { id: conversationId },
        {
          messageRetentionMinutes: retentionOf(told.minutes),
          messageRetentionChosenAt: told.chosenAt,
        },
      );
      return true;
    });
  }

  /**
   * The chat's retention as someone in it chose it, to tell the other
   * person's server with each message; null while it is this server's
   * default.
   */
  async chosenRetention(
    conversationId: string,
  ): Promise<ChosenRetention | null> {
    const conversation = await this.db
      .getRepository(Conversation)
      .findOneBy({ id: conversationId });
    if (!conversation?.messageRetentionChosenAt) return null;
    return {
      minutes: conversation.messageRetentionMinutes ?? 0,
      chosenAt: conversation.messageRetentionChosenAt,
    };
  }

  /**
   * The server of `otherActorId`, the person on another server in the
   * conversation, says they accepted the request a person of this server
   * sent them. Whether there was such a request to accept.
   */
  async acceptedByOther(
    conversationId: string,
    otherActorId: string,
  ): Promise<boolean> {
    const pending: Pending = [];
    const accepted = await this.db.transaction(async (manager) => {
      const conversation = await this.lock(manager, { id: conversationId });
      if (!conversation || conversation.acceptedAt) return false;
      const local = await this.localPeople(manager, conversation);
      // Theirs to accept: they are in it, from elsewhere, and didn't ask.
      if (
        (conversation.actorLowId !== otherActorId &&
          conversation.actorHighId !== otherActorId) ||
        conversation.openedByActorId === otherActorId ||
        local.has(otherActorId)
      )
        return false;
      await this.markAccepted(manager, conversation, local, pending);
      return true;
    });
    this.emit(pending);
    return accepted;
  }

  /**
   * Takes the turn to ask the other person's server what it sent
   * `actorId`, a person of this server, and may not have delivered: one
   * turn in `everyMs` for a conversation, none for a request they
   * declined, none while they block the other person. Answers where the
   * last run stopped, and whether this one only moves past what was sent
   * (after an unblock, or a declined request reopened), which is not
   * held back by the wait. Null when it is not their turn.
   */
  async beginCatchUp(
    conversationId: string,
    actorId: string,
    everyMs: number,
  ): Promise<{ cursor: string | null; discard: boolean } | null> {
    const now = this.clock.now();
    const begun = await this.db
      .createQueryBuilder()
      .update(ConversationParticipant)
      .set({ catchUpAskedAt: new Date(now) })
      .where('conversation_id = :conversationId AND actor_id = :actorId', {
        conversationId,
        actorId,
      })
      .andWhere(
        `(catch_up_discard OR catch_up_asked_at IS NULL
          OR catch_up_asked_at <= :before)`,
        { before: new Date(now - everyMs) },
      )
      .andWhere(
        `NOT EXISTS (SELECT 1 FROM conversations c
          WHERE c.id = :conversationId AND c.declined_at IS NOT NULL)`,
      )
      .andWhere(
        `NOT EXISTS (SELECT 1 FROM blocks b
          JOIN conversations c ON c.id = :conversationId
          WHERE b.blocker_actor_id = :actorId
            AND b.blocked_actor_id IN (c.actor_low_id, c.actor_high_id))`,
      )
      .returning('catch_up_cursor, catch_up_discard')
      .execute();
    const [row] = begun.raw as {
      catch_up_cursor: string | null;
      catch_up_discard: boolean;
    }[];
    return row
      ? { cursor: row.catch_up_cursor, discard: row.catch_up_discard }
      : null;
  }

  /**
   * Keeps where a catch-up run got to: `to`, if the cursor is still at
   * `from`, where the run read it, and the conversation still in the
   * mode the run began in (`discard`). A run that only moved past what
   * was sent and is `finished` ends that mode. False when another run
   * moved the cursor, or an unblock changed the mode: this run stops, so
   * that it neither moves the cursor back nor stores what is to be moved
   * past.
   */
  async moveCatchUp(
    conversationId: string,
    actorId: string,
    {
      from,
      to,
      discard,
      finished,
    }: {
      from: string | null;
      to: string | null;
      discard: boolean;
      finished: boolean;
    },
  ): Promise<boolean> {
    const moved = await this.db
      .createQueryBuilder()
      .update(ConversationParticipant)
      .set({
        catchUpCursor: to,
        ...(discard && finished ? { catchUpDiscard: false } : {}),
      })
      .where('conversation_id = :conversationId AND actor_id = :actorId', {
        conversationId,
        actorId,
      })
      .andWhere('catch_up_cursor IS NOT DISTINCT FROM :from', { from })
      .andWhere('catch_up_discard = :discard', { discard })
      .execute();
    return (moved.affected ?? 0) > 0;
  }

  /**
   * The two became friends: a request between them, also a declined one,
   * is accepted. Each server does this for itself when it learns of the
   * friendship, so the other one is not told.
   */
  async acceptBetween(actorId: string, otherActorId: string): Promise<void> {
    const pending: Pending = [];
    const [actorLowId, actorHighId] = pairOf(actorId, otherActorId);
    await this.db.transaction(async (manager) => {
      const conversation = await this.lock(manager, {
        actorLowId,
        actorHighId,
      });
      if (!conversation || conversation.acceptedAt) return;
      const local = await this.localPeople(manager, conversation);
      await this.markAccepted(manager, conversation, local, pending);
    });
    this.emit(pending);
  }

  /**
   * `blocker`, a person of this server, blocks `blocked`: nothing about
   * messages from them is taken any more, and they are not told. A request
   * of theirs that waits for the blocker is declined. History both have
   * stays. Again changes nothing.
   */
  async block(blocker: Actor, blocked: Actor): Promise<void> {
    if (blocker.id === blocked.id) throw blockSelf();
    const [actorLowId, actorHighId] = pairOf(blocker.id, blocked.id);
    const added = await this.db.transaction(async (manager) => {
      // Locked first: a message sent or received meanwhile is before the
      // block or after it, also when the two have no conversation yet.
      await lockPair(manager, actorLowId, actorHighId);
      const conversation = await this.lock(manager, {
        actorLowId,
        actorHighId,
      });
      const inserted = await manager
        .createQueryBuilder()
        .insert()
        .into(Block)
        .values({
          id: newId(),
          blockerActorId: blocker.id,
          blockedActorId: blocked.id,
        })
        .orIgnore()
        .returning('id')
        .execute();
      if (
        conversation &&
        !conversation.acceptedAt &&
        !conversation.declinedAt &&
        conversation.openedByActorId === blocked.id
      ) {
        // Only a request the blocker has in their list: one that has said
        // nothing yet is left as it is, for after the block.
        const waits = await manager.existsBy(ConversationParticipant, {
          conversationId: conversation.id,
          actorId: blocker.id,
          lastMessageId: Not(IsNull()),
        });
        if (waits)
          await this.markDeclined(
            manager,
            conversation,
            blocker.id,
            await this.localPeople(manager, conversation),
          );
      }
      return (inserted.raw as unknown[]).length > 0;
    });
    if (added) this.activity.record('block.added', { actorId: blocker.id });
  }

  /**
   * Takes a block back: things are as they were before it. What the other
   * person sent meanwhile never arrives, so when they are on another
   * server the next catch-up only moves past it.
   */
  async unblock(blocker: Actor, blocked: Actor): Promise<void> {
    const [actorLowId, actorHighId] = pairOf(blocker.id, blocked.id);
    const removed = await this.db.transaction(async (manager) => {
      const conversation = await this.lock(manager, {
        actorLowId,
        actorHighId,
      });
      const deleted = await manager.delete(Block, {
        blockerActorId: blocker.id,
        blockedActorId: blocked.id,
      });
      if (!deleted.affected) return false;
      if (conversation && blocked.domain !== null)
        await manager.update(
          ConversationParticipant,
          { conversationId: conversation.id, actorId: blocker.id },
          { catchUpDiscard: true },
        );
      return true;
    });
    if (removed) this.activity.record('block.removed', { actorId: blocker.id });
  }

  /** Whom a person blocked, the newest block first. The cursor is a block's id. */
  async blocks(
    viewerActorId: string,
    page: { cursor?: string; limit: number },
  ): Promise<{ items: Block[]; nextCursor: string | null }> {
    const builder = this.db
      .getRepository(Block)
      .createQueryBuilder('b')
      .where('b.blocker_actor_id = :viewerActorId', { viewerActorId });
    if (page.cursor !== undefined)
      builder.andWhere('b.id < :cursor', { cursor: page.cursor });
    const rows = await builder
      .orderBy('b.id', 'DESC')
      .limit(page.limit + 1)
      .getMany();
    const items = rows.slice(0, page.limit);
    return {
      items,
      nextCursor: rows.length > page.limit ? (items.at(-1)?.id ?? null) : null,
    };
  }

  byUri(uri: string): Promise<Message | null> {
    return this.db.getRepository(Message).findOneBy({ uri });
  }

  /**
   * What `senderActorId` sent the other person of the conversation, oldest
   * first after the message `after`: for that person's server, which asks
   * for what it missed. A deleted message is in it, empty; one that was
   * kept from the other person is not.
   */
  async sentAfter(
    conversationId: string,
    senderActorId: string,
    after: string | null,
    limit: number,
  ): Promise<{ items: Message[]; hasMore: boolean }> {
    const builder = this.db
      .getRepository(Message)
      .createQueryBuilder('m')
      .where('m.conversation_id = :conversationId', { conversationId })
      .andWhere('m.sender_actor_id = :senderActorId', { senderActorId })
      .andWhere('NOT m.undelivered');
    if (after !== null) builder.andWhere('m.id > :after', { after });
    const rows = await builder
      .orderBy('m.id', 'ASC')
      .limit(limit + 1)
      .getMany();
    return { items: rows.slice(0, limit), hasMore: rows.length > limit };
  }

  /** The oldest message of `senderActorId` in the conversation, emptied since or not. */
  firstOf(
    conversationId: string,
    senderActorId: string,
  ): Promise<Message | null> {
    return this.db.getRepository(Message).findOne({
      where: { conversationId, senderActorId },
      order: { id: 'ASC' },
    });
  }

  /**
   * A page of the conversation as the viewer sees it: newest first, from
   * the newest or before `before`; or oldest first after `after`, for a
   * device that was away. A deleted message is in it, empty.
   */
  async page(
    conversationId: string,
    viewerActorId: string,
    query: { before?: string; after?: string; limit: number },
  ): Promise<{ items: Message[]; hasMore: boolean }> {
    await this.find(conversationId, viewerActorId);
    const forward = query.after !== undefined;
    const builder = this.db
      .getRepository(Message)
      .createQueryBuilder('m')
      .where('m.conversation_id = :conversationId', { conversationId })
      // What was not delivered is its sender's alone.
      .andWhere('(m.sender_actor_id = :viewer OR NOT m.undelivered)', {
        viewer: viewerActorId,
      });
    if (forward) builder.andWhere('m.id > :after', { after: query.after });
    else if (query.before !== undefined)
      builder.andWhere('m.id < :before', { before: query.before });
    const rows = await builder
      .orderBy('m.id', forward ? 'ASC' : 'DESC')
      .limit(query.limit + 1)
      .getMany();
    return {
      items: rows.slice(0, query.limit),
      hasMore: rows.length > query.limit,
    };
  }

  /**
   * Deletes a message for both people: its row stays, empty, so a device
   * that was away learns of it. Only who sent it may; again changes
   * nothing.
   */
  async remove(
    conversationId: string,
    messageId: string,
    sender: Actor,
  ): Promise<void> {
    const { other } = await this.find(conversationId, sender.id);
    let recorded = false;
    let storageKeys: string[] = [];
    /** Whether the other person had it; null when it was deleted before. */
    const delivered = await this.db.transaction(async (manager) => {
      const mine = { id: messageId, conversationId, senderActorId: sender.id };
      const emptied = await manager
        .createQueryBuilder()
        .update(Message)
        .set({ ciphertext: null, deletedAt: new Date(this.clock.now()) })
        .where(mine)
        .andWhere('deleted_at IS NULL')
        .returning('uri, undelivered')
        .execute();
      const [row] = emptied.raw as { uri: string; undelivered: boolean }[];
      if (!row) {
        if (await manager.existsBy(Message, mine)) return null;
        throw messageNotFound();
      }
      storageKeys = await this.detach(manager, messageId);
      // Its row stays, emptied: its reactions go with what it said.
      await manager.delete(MessageReaction, { messageId });
      if (!row.undelivered && other.domain !== null) {
        await this.outbox.add(
          manager,
          messageDeleted({
            conversationId,
            uri: row.uri,
            senderActorId: sender.id,
            recipientActorId: other.id,
          }),
        );
        recorded = true;
      }
      return !row.undelivered;
    });
    if (delivered === null) return;

    await this.discard(storageKeys);
    if (recorded) this.outbox.notify();
    this.activity.record('message.deleted', {
      actorId: sender.id,
      conversationId,
      messageId,
    });
    const told = [sender.id];
    if (delivered && other.domain === null) told.push(other.id);
    this.emit(
      told.map((actorId) => [
        MESSAGE_EVENTS.deleted,
        { conversationId, messageId, actorId },
      ]),
    );
  }

  /**
   * The server of `senderActorId`, a person on another server, says they
   * deleted the message. Whether there was one of theirs to delete.
   */
  async removeRemote(uri: string, senderActorId: string): Promise<boolean> {
    let storageKeys: string[] = [];
    const row = await this.db.transaction(async (manager) => {
      const emptied = await manager
        .createQueryBuilder()
        .update(Message)
        .set({ ciphertext: null, deletedAt: new Date(this.clock.now()) })
        .where({ uri, senderActorId })
        .andWhere('deleted_at IS NULL')
        .returning('id, conversation_id')
        .execute();
      const [found] = emptied.raw as { id: string; conversation_id: string }[];
      // Those of its files this server fetched are deleted with it, and
      // its reactions.
      if (found) {
        storageKeys = await this.detach(manager, found.id);
        await manager.delete(MessageReaction, { messageId: found.id });
      }
      return found;
    });
    if (!row) return false;
    await this.discard(storageKeys);
    const people = await this.db
      .getRepository(ConversationParticipant)
      .findBy({ conversationId: row.conversation_id });
    this.emit(
      people.map(({ actorId }) => [
        MESSAGE_EVENTS.deleted,
        { conversationId: row.conversation_id, messageId: row.id, actorId },
      ]),
    );
    return true;
  }

  /**
   * The viewer read the conversation up to a message they see in it.
   * Never moves backwards: a device that was behind changes nothing.
   */
  async markRead(
    conversationId: string,
    viewerActorId: string,
    upTo: string,
  ): Promise<void> {
    await this.find(conversationId, viewerActorId);
    const seen = await this.db
      .getRepository(Message)
      .createQueryBuilder('m')
      .where('m.id = :upTo AND m.conversation_id = :conversationId', {
        upTo,
        conversationId,
      })
      .andWhere('(m.sender_actor_id = :viewer OR NOT m.undelivered)', {
        viewer: viewerActorId,
      })
      .getExists();
    if (!seen) throw messageNotFound();
    const moved = await this.db
      .createQueryBuilder()
      .update(ConversationParticipant)
      .set({ lastReadMessageId: upTo })
      .where({ conversationId, actorId: viewerActorId })
      .andWhere(
        '(last_read_message_id IS NULL OR last_read_message_id < :upTo)',
        { upTo },
      )
      .execute();
    if (moved.affected)
      this.emit([
        [MESSAGE_EVENTS.read, { conversationId, actorId: viewerActorId, upTo }],
      ]);
  }

  /**
   * One of a person's two lists, newest activity first: `chats` (accepted
   * conversations and requests of their own) or `requests` (those that
   * wait for them). A conversation is in a list once it has a message the
   * person sees. The cursor is the last row's `lastMessageId`.
   */
  async list(
    viewerActorId: string,
    list: keyof typeof LISTS,
    page: { cursor?: string; limit: number },
  ): Promise<{ items: ConversationRow[]; nextCursor: string | null }> {
    const rows = await this.rows(
      viewerActorId,
      `p.last_message_id IS NOT NULL AND ${LISTS[list]}
         AND ($2::uuid IS NULL OR p.last_message_id < $2::uuid)
       ORDER BY p.last_message_id DESC
       LIMIT $3`,
      [page.cursor ?? null, page.limit + 1],
    );
    const items = rows.slice(0, page.limit);
    return {
      items,
      nextCursor:
        rows.length > page.limit ? (items.at(-1)?.lastMessageId ?? null) : null,
    };
  }

  /** One conversation as a list shows it to `viewerActorId`, a person of this server in it. */
  async row(
    conversationId: string,
    viewerActorId: string,
  ): Promise<ConversationRow> {
    const [row] = await this.rows(viewerActorId, `c.id = $2`, [conversationId]);
    if (!row) throw conversationNotFound();
    return row;
  }

  /** Whether `blockerActorId`, a person of this server, blocked the other. */
  isBlocked(blockerActorId: string, blockedActorId: string): Promise<boolean> {
    return this.db
      .getRepository(Block)
      .existsBy({ blockerActorId, blockedActorId });
  }

  /**
   * Keeps a file `uploader`, a person of this server, encrypted on their
   * device for this conversation, until a message of theirs takes it
   * (`send`) or a day passes (`AttachmentsCleanup`). Files go only into an
   * accepted conversation, and not to someone the uploader blocked. The
   * server can check its size and that it starts as an encrypted file
   * does, nothing more.
   */
  async upload(
    conversationId: string,
    uploader: Actor,
    bytes: Buffer,
  ): Promise<MessageAttachment> {
    const { conversation, other } = await this.find(
      conversationId,
      uploader.id,
    );
    if (!conversation.acceptedAt) throw sendRefused('request_no_files');
    if (await this.isBlocked(uploader.id, other.id))
      throw sendRefused('blocked_by_sender');
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw attachmentTooLarge();
    if (
      bytes.length < MIN_ATTACHMENT_BYTES ||
      !bytes.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC)
    )
      throw uploadInvalid();

    const attachments = this.db.getRepository(MessageAttachment);
    const id = newId();
    const storageKey = await this.files.put(bytes);
    try {
      await attachments.insert({
        id,
        conversationId,
        uploaderActorId: uploader.id,
        messageId: null,
        storageKey,
        byteSize: bytes.length,
        remoteId: null,
        // By the clock the cleanup counts its day with.
        createdAt: new Date(this.clock.now()),
      });
    } catch (error) {
      await this.discard([storageKey]);
      throw error;
    }
    this.activity.record('attachment.uploaded', {
      actorId: uploader.id,
      conversationId,
      attachmentId: id,
    });
    return attachments.findOneByOrFail({ id });
  }

  /**
   * A file of the conversation the viewer may have: their own upload, or
   * one in a message they see that is not deleted.
   */
  async attachment(
    conversationId: string,
    attachmentId: string,
    viewerActorId: string,
  ): Promise<MessageAttachment> {
    await this.find(conversationId, viewerActorId);
    const file = await this.db
      .getRepository(MessageAttachment)
      .createQueryBuilder('a')
      .leftJoin(Message, 'm', 'm.id = a.message_id')
      .where('a.id = :attachmentId AND a.conversation_id = :conversationId', {
        attachmentId,
        conversationId,
      })
      .andWhere(
        `(a.uploader_actor_id = :viewer
          OR (m.deleted_at IS NULL AND NOT m.undelivered))`,
        { viewer: viewerActorId },
      )
      .getOne();
    if (!file) throw attachmentNotFound();
    return file;
  }

  /**
   * Keeps where this server stored its copy of a file that was on its
   * sender's server only, fetched for a device that asked. False when it
   * has a copy already (another request was first) or is gone with its
   * message: the caller's copy is then one too many.
   */
  async keepFetched(
    attachmentId: string,
    storageKey: string,
  ): Promise<boolean> {
    const kept = await this.db
      .getRepository(MessageAttachment)
      .update({ id: attachmentId, storageKey: IsNull() }, { storageKey });
    return (kept.affected ?? 0) > 0;
  }

  /**
   * A file a person of this server sent, with its conversation: uploaded
   * here (not a copy of another server's), in a message that is neither
   * deleted nor kept from the other person. Who asks decides nothing here.
   */
  async sentFile(attachmentId: string): Promise<{
    file: MessageAttachment;
    conversation: Conversation;
  } | null> {
    const file = await this.db
      .getRepository(MessageAttachment)
      .createQueryBuilder('a')
      .innerJoin(Message, 'm', 'm.id = a.message_id')
      .innerJoinAndSelect('a.conversation', 'c')
      .where('a.id = :attachmentId', { attachmentId })
      .andWhere('a.remote_id IS NULL AND a.storage_key IS NOT NULL')
      .andWhere('m.deleted_at IS NULL AND NOT m.undelivered')
      .andWhere('m.sender_actor_id = a.uploader_actor_id')
      .getOne();
    const conversation = file?.conversation;
    if (!file || !conversation) return null;
    delete file.conversation;
    return { file, conversation };
  }

  /** The files of each of these messages that has any, by message id. */
  async attachmentsOf(
    messageIds: readonly string[],
  ): Promise<Map<string, MessageAttachment[]>> {
    const files = new Map<string, MessageAttachment[]>();
    if (messageIds.length === 0) return files;
    const rows = await this.db.getRepository(MessageAttachment).find({
      where: { messageId: In([...messageIds]) },
      order: { id: 'ASC' },
    });
    for (const row of rows) {
      const of = files.get(row.messageId!) ?? [];
      files.set(row.messageId!, [...of, row]);
    }
    return files;
  }

  /**
   * What a person hasn't seen: the other people's messages after the last
   * one read, over accepted conversations and group chats, and how many
   * requests and invitations wait.
   */
  async unread(viewerActorId: string): Promise<UnreadMessages> {
    const [counts] = await this.db.query<
      {
        messages: string;
        requests: string;
        groups: number;
        invitations: number;
        /** In groups of other servers, by whose they are. */
        elsewhere: { owner: string; groups: number; invitations: number }[];
      }[]
    >(
      `SELECT
         (SELECT count(*) FROM conversation_participants p
            JOIN conversations c ON c.id = p.conversation_id
            JOIN messages u ON ${UNREAD}
          WHERE p.actor_id = $1 AND c.accepted_at IS NOT NULL
            -- Conversations read to their end are not looked into.
            AND (p.last_read_message_id IS NULL
              OR p.last_message_id > p.last_read_message_id)) AS messages,
         (SELECT count(*) FROM conversation_participants p
            JOIN conversations c ON c.id = p.conversation_id
          WHERE p.actor_id = $1 AND p.last_message_id IS NOT NULL
            AND ${LISTS.requests}) AS requests,
         (SELECT count(*)::int FROM group_chat_members m
            JOIN group_chat_messages g ON ${UNREAD_IN_GROUP}
          WHERE m.actor_id = $1 AND NOT m.muted) AS groups,
         (SELECT count(*)::int FROM group_chat_members m
            JOIN group_chats c ON ${INVITED_TO_GROUP}
          WHERE m.actor_id = $1) AS invitations,
         (SELECT COALESCE(json_agg(e), '[]') FROM (
            SELECT o.uri AS owner,
                COALESCE(sum((r.standing->>'unreadCount')::int)
                  FILTER (WHERE ${UNREAD_ELSEWHERE}), 0)::int AS groups,
                (count(*) FILTER (WHERE ${INVITED_ELSEWHERE}))::int AS invitations
              FROM remote_group_chats r JOIN actors o ON o.id = r.owner_id
             WHERE r.actor_id = $1 GROUP BY o.uri) e) AS elsewhere`,
      [viewerActorId, new Date(this.clock.now())],
    );
    let { groups, invitations } = counts;
    for (const there of counts.elsewhere) {
      if (!there.groups && !there.invitations) continue;
      // Not shown either (GroupChatsElsewhere): nobody could read them.
      if (await this.blockedServers.isBlockedUrl(there.owner)) continue;
      groups += there.groups;
      invitations += there.invitations;
    }
    return {
      messages: Number(counts.messages) + groups,
      ...(groups ? { groups } : {}),
      requests: Number(counts.requests),
      ...(invitations ? { invitations } : {}),
    };
  }

  /**
   * Conversations of the viewer's as lists show them: `where` chooses them
   * (and may order and limit), with `$1` the viewer and `params` from `$2`.
   */
  private async rows(
    viewerActorId: string,
    where: string,
    params: unknown[],
  ): Promise<ConversationRow[]> {
    const rows = await this.db.query<ListRow[]>(
      `SELECT c.*, p.last_message_id, m.created_at AS last_message_at,
              ${BLOCKED_BY_VIEWER} AS blocked_by_me,
              (SELECT count(*) FROM messages u WHERE ${UNREAD}) AS unread_count
       FROM conversation_participants p
       JOIN conversations c ON c.id = p.conversation_id
       LEFT JOIN messages m ON m.id = p.last_message_id
       WHERE p.actor_id = $1 AND ${where}`,
      [viewerActorId, ...params],
    );
    return rows.map((row): ConversationRow => {
      const conversation = this.db.getRepository(Conversation).create({
        id: row.id,
        actorLowId: row.actor_low_id,
        actorHighId: row.actor_high_id,
        openedByActorId: row.opened_by_actor_id,
        acceptedAt: row.accepted_at,
        declinedAt: row.declined_at,
        messageRetentionMinutes: row.message_retention_minutes,
        createdAt: row.created_at,
      });
      return {
        conversation,
        otherActorId: otherOf(conversation, viewerActorId),
        state: stateFor(conversation, viewerActorId),
        blockedByMe: row.blocked_by_me,
        lastMessageId: row.last_message_id,
        lastMessageAt: row.last_message_at,
        unreadCount: Number(row.unread_count),
      };
    });
  }

  /**
   * Makes the conversation of the two unless there is one, with a row of
   * their own for each of them who is of this server. Whether it made it.
   */
  private async create(
    manager: EntityManager,
    {
      opener,
      other,
      accepted,
    }: { opener: Actor; other: Actor; accepted: boolean },
  ): Promise<boolean> {
    const [actorLowId, actorHighId] = pairOf(opener.id, other.id);
    const id = newId();
    const inserted = await manager
      .createQueryBuilder()
      .insert()
      .into(Conversation)
      .values({
        id,
        actorLowId,
        actorHighId,
        openedByActorId: opener.id,
        acceptedAt: accepted ? new Date(this.clock.now()) : null,
        declinedAt: null,
        messageRetentionMinutes: retentionOf(
          this.config.get('DEFAULT_MESSAGE_RETENTION', { infer: true }),
        ),
      })
      // Both may ask at once: the pair has one row, whoever made it.
      .orIgnore()
      .returning('id')
      .execute();
    if ((inserted.raw as unknown[]).length === 0) return false;
    await manager.insert(
      ConversationParticipant,
      [opener, other]
        .filter((actor) => actor.domain === null)
        .map((actor) => ({ conversationId: id, actorId: actor.id })),
    );
    return true;
  }

  /**
   * The conversation, its row locked until the transaction ends: what
   * changes its messages or answers its request goes one at a time. `FOR
   * NO KEY UPDATE`, so rows that only refer to it (a new message) don't
   * wait for the lock.
   */
  /** When a message stored now expires under `retentionMinutes`; null: kept. */
  private expiresAt(retentionMinutes: number | null): Date | null {
    return retentionMinutes === null
      ? null
      : new Date(this.clock.now() + retentionMinutes * 60_000);
  }

  private lock(
    manager: EntityManager,
    where: { id: string } | { actorLowId: string; actorHighId: string },
  ): Promise<Conversation | null> {
    return manager.findOne(Conversation, {
      where,
      lock: { mode: 'for_no_key_update' },
    });
  }

  /**
   * The conversation locked, for a change `actorId` makes to it as one of
   * its people of this server; `local` is who of its two is of this server.
   * Anyone else is answered as if it didn't exist.
   */
  /**
   * The conversation, locked until the transaction ends, and which of its
   * two people are of this server; `actorId` must be one of them, or it
   * is not found.
   */
  async lockFor(
    manager: EntityManager,
    conversationId: string,
    actorId: string,
  ): Promise<{ conversation: Conversation; local: Set<string> }> {
    const conversation = await this.lock(manager, { id: conversationId });
    const local =
      conversation && (await this.localPeople(manager, conversation));
    if (!conversation || !local?.has(actorId)) throw conversationNotFound();
    return { conversation, local };
  }

  /**
   * Accepts the locked conversation, and queues telling its people of this
   * server. One that was declined dropped what the other person sent
   * since: when they are on another server, the next catch-up must not
   * bring it.
   */
  private async markAccepted(
    manager: EntityManager,
    conversation: Conversation,
    local: ReadonlySet<string>,
    pending: Pending,
  ): Promise<void> {
    const conversationId = conversation.id;
    const reopened = conversation.declinedAt !== null;
    const acceptedAt = new Date(this.clock.now());
    await manager.update(
      Conversation,
      { id: conversationId },
      { acceptedAt, declinedAt: null },
    );
    Object.assign(conversation, { acceptedAt, declinedAt: null });
    // Of the two, only people of this server have a row.
    if (reopened && local.size === 1)
      await manager.update(
        ConversationParticipant,
        { conversationId },
        { catchUpDiscard: true },
      );
    for (const actorId of local)
      pending.push([MESSAGE_EVENTS.accepted, { conversationId, actorId }]);
  }

  /**
   * Declines the locked request for `declinerActorId`, the person it was
   * sent to: it leaves their lists, and its messages (all of them its
   * opener's) are no longer theirs to see. An opener of this server keeps
   * them, as theirs alone. What another server sent is emptied, and its
   * rows stay, unseen: accepting the request later names its first one.
   */
  private async markDeclined(
    manager: EntityManager,
    conversation: Conversation,
    declinerActorId: string,
    local: ReadonlySet<string>,
  ): Promise<void> {
    const conversationId = conversation.id;
    const declinedAt = new Date(this.clock.now());
    await manager.update(Conversation, { id: conversationId }, { declinedAt });
    Object.assign(conversation, { declinedAt });
    await manager.update(
      ConversationParticipant,
      { conversationId, actorId: declinerActorId },
      { lastMessageId: null, lastReadMessageId: null },
    );
    const theirs = {
      conversationId,
      senderActorId: conversation.openedByActorId,
    };
    await manager.update(
      Message,
      theirs,
      local.has(conversation.openedByActorId)
        ? { undelivered: true }
        : { undelivered: true, ciphertext: null, deletedAt: declinedAt },
    );
  }

  /** Who of the conversation's two is of this server: those with a row of their own. */
  private async localPeople(
    manager: EntityManager,
    conversation: Conversation,
  ): Promise<Set<string>> {
    const rows = await manager.find(ConversationParticipant, {
      select: { actorId: true },
      where: { conversationId: conversation.id },
    });
    return new Set(rows.map((row) => row.actorId));
  }

  /** How many messages the person has in the conversation, and how many of them the other got. */
  private async sentBy(
    manager: EntityManager,
    conversationId: string,
    senderActorId: string,
  ): Promise<{ total: number; delivered: number }> {
    const [row] = await manager.query<{ total: string; delivered: string }[]>(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE NOT undelivered) AS delivered
       FROM messages WHERE conversation_id = $1 AND sender_actor_id = $2`,
      [conversationId, senderActorId],
    );
    return { total: Number(row.total), delivered: Number(row.delivered) };
  }

  /** The id the next message must sort after. Call with the conversation locked. */
  private async newestId(
    manager: EntityManager,
    conversationId: string,
  ): Promise<string | null> {
    const newest = await manager.findOne(Message, {
      select: { id: true },
      where: { conversationId },
      order: { id: 'DESC' },
    });
    return newest?.id ?? null;
  }

  /** The newest message these people see in the conversation is now this one. */
  private async moveLast(
    manager: EntityManager,
    conversationId: string,
    actorIds: string[],
    messageId: string,
  ): Promise<void> {
    await manager
      .createQueryBuilder()
      .update(ConversationParticipant)
      .set({ lastMessageId: messageId })
      .where('conversation_id = :conversationId', { conversationId })
      .andWhere('actor_id IN (:...actorIds)', { actorIds })
      .execute();
  }

  /**
   * Deletes the rows of a message's files. Answers the stored ones, to
   * `discard()` once the transaction has committed.
   */
  private async detach(
    manager: EntityManager,
    messageId: string,
  ): Promise<string[]> {
    const { raw } = await manager
      .createQueryBuilder()
      .delete()
      .from(MessageAttachment)
      .where('message_id = :messageId', { messageId })
      .returning('storage_key')
      .execute();
    return (raw as { storage_key: string | null }[]).flatMap(
      (row) => row.storage_key ?? [],
    );
  }

  /**
   * Deletes stored files whose rows are gone. A failure leaves ciphertext
   * nothing links to, never a link to nothing: logged, not thrown.
   */
  private async discard(storageKeys: readonly string[]): Promise<void> {
    await this.files.delete(storageKeys).catch((error: unknown) => {
      this.logger.error(
        'Deleting the files of a message failed',
        error instanceof Error ? error.stack : String(error),
      );
    });
  }

  /** Stores an envelope unless its key id is taken. Whether it stored it. */
  private async insertKey(
    conversationId: string,
    creatorActorId: string,
    envelope: EnvelopeInput,
  ): Promise<boolean> {
    const inserted = await this.db
      .createQueryBuilder()
      .insert()
      .into(ConversationKey)
      .values({
        id: envelope.keyId,
        conversationId,
        creatorActorId,
        creatorKeyVersion: envelope.creatorKeyVersion,
        envelope,
      })
      .orIgnore()
      .returning('id')
      .execute();
    return (inserted.raw as unknown[]).length > 0;
  }

  /** Tells the conversation's people of this server that it has a new key. */
  private async tellOfKey(
    conversationId: string,
    keyId: string,
  ): Promise<void> {
    const people = await this.db
      .getRepository(ConversationParticipant)
      .findBy({ conversationId });
    this.emit(
      people.map(({ actorId }) => [
        MESSAGE_EVENTS.keyAdded,
        { conversationId, keyId, actorId },
      ]),
    );
  }

  private emit(pending: Pending): void {
    for (const [name, payload] of pending) this.events.emit(name, payload);
  }
}

/** Whether `told` is a choice newer than the one `conversation` has. */
function isNewer(
  told: ChosenRetention | undefined,
  conversation: Pick<Conversation, 'messageRetentionChosenAt'>,
): told is ChosenRetention {
  return (
    told !== undefined &&
    (conversation.messageRetentionChosenAt === null ||
      told.chosenAt > conversation.messageRetentionChosenAt)
  );
}
