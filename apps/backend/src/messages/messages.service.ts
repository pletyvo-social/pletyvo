import { Injectable, Logger } from '@nestjs/common';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import type { ConversationKey } from '../conversations/conversation-key.entity.js';
import {
  attachmentUnavailable,
  blockSelf,
  conversationNotFound,
  uploadRequired,
} from '../conversations/conversation.errors.js';
import type { Conversation } from '../conversations/conversation.entity.js';
import {
  type ConversationRow,
  ConversationsService,
} from '../conversations/conversations.service.js';
import type { MessageAttachment } from '../conversations/message-attachment.entity.js';
import {
  MessageReactionsService,
  type StoredReaction,
} from '../conversations/message-reactions.service.js';
import type { Message } from '../conversations/message.entity.js';
import { formatRetention } from '../conversations/message-retention.js';
import type { E2eeAccount } from '../e2ee/e2ee-account.entity.js';
import { E2eeAccounts } from '../e2ee/e2ee-accounts.service.js';
import { notAvailable, setupRequired } from '../e2ee/e2ee.errors.js';
import type {
  AccountRecordInput,
  TrustMarkInput,
} from '../e2ee/e2ee.schemas.js';
import type { KeyRecordView } from '../e2ee/e2ee.views.js';
import { logFailure } from '../federation/federation-logging.js';
import { RemoteE2ee } from '../federation/remote-e2ee.js';
import { RemoteMessages } from '../federation/remote-messages.js';
import { OpaqueFiles } from '../media/opaque-files.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { User } from '../users/user.entity.js';
import { CatchUp } from './catch-up.js';
import { MessagePeople } from './message-people.js';
import type {
  AddKeyInput,
  BlockListQuery,
  ConversationListQuery,
  MarkReadInput,
  MessagePageQuery,
  ReactToMessageInput,
  SendMessageInput,
} from './message.schemas.js';
import type {
  AttachmentLink,
  BlockList,
  ChatKeyList,
  ChatKeyView,
  ConversationPage,
  ConversationView,
  MessageAttachmentView,
  MessagePage,
  MessageReactionList,
  MessageReactionView,
  MessageView,
  UnreadMessages,
} from './message.views.js';

/**
 * How long the key record read from another server is gone by before
 * that server is asked again: someone who started over there is noticed
 * here within this long.
 */
const REMOTE_RECORD_FRESH_MS = 5 * 60_000;

/**
 * How long a request of the user's waits for what another server is asked
 * on the way (what it missed, chat keys that are not here): the asking
 * goes on after that, and the answer has what was there in time.
 */
const REMOTE_WAIT_MS = 5000;

/** Chat keys that are not here, asked of the other server in one request for the keys. */
const MISSING_KEYS_ASKED = 5;

/** `count` of `items` picked at random, or all of them when there are no more. */
function someOf<T>(items: readonly T[], count: number): T[] {
  const picked = [...items];
  for (let i = 0; i < Math.min(count, picked.length); i++) {
    const j = i + Math.floor(Math.random() * (picked.length - i));
    [picked[i], picked[j]] = [picked[j], picked[i]];
  }
  return picked.slice(0, count);
}

/**
 * The client API of encrypted messages: who the signed-in user is and may
 * reach, and what they are answered. The rules of conversations
 * themselves are ConversationsService's; the keys are E2eeAccounts'. What
 * is on the server of a person elsewhere is read from it here, in the
 * user's name, and kept: their key record (RemoteE2ee), what they sent
 * and this server missed (CatchUp), chat keys and files.
 */
@Injectable()
export class MessagesService {
  private readonly logger = new Logger('Messages');

  constructor(
    private readonly conversations: ConversationsService,
    private readonly accounts: E2eeAccounts,
    private readonly people: MessagePeople,
    private readonly actors: ActorsService,
    private readonly profiles: ProfilesService,
    private readonly files: OpaqueFiles,
    private readonly remote: RemoteE2ee,
    private readonly clock: Clock,
    private readonly catchUp: CatchUp,
    private readonly remoteMessages: RemoteMessages,
    private readonly reactions: MessageReactionsService,
  ) {}

  /**
   * Someone's current key record, and the user's marks about them. No
   * record is answered for someone who blocked the user, as if they had
   * never turned messages on: a block is not told.
   */
  async keyRecord(user: User, handle: string): Promise<KeyRecordView> {
    const person = await this.people.find(user, handle, 'resolve');
    const self = await this.self(user);
    await this.people.mayReach(self, person);
    const record = await this.available(self, person);
    return {
      record: this.accounts.recordView(record, person.uri),
      marks: await this.accounts.marksAbout(user.actorId, person.id),
    };
  }

  /** Keeps the user's mark that they accept one key version of someone. */
  async trust(
    user: User,
    handle: string,
    { keyVersion, mark }: TrustMarkInput,
  ): Promise<void> {
    const person = await this.people.find(user, handle, 'known');
    // A mark is about a record the user's device was handed.
    if (!(await this.accounts.version(person.id, keyVersion)))
      throw notAvailable();
    await this.accounts.putMark(user.actorId, person.id, keyVersion, mark);
  }

  /**
   * The user's conversation with someone, made if there is none. One that
   * is there is answered whatever happened since; a new one needs the
   * other person's keys to be there for the user.
   */
  async open(user: User, handle: string): Promise<ConversationView> {
    const self = await this.self(user);
    const other = await this.people.find(user, handle, 'resolve');
    if (!(await this.accounts.current(self.id))) throw setupRequired();
    const existing = await this.conversations.between(self.id, other.id);
    if (!existing) {
      await this.people.mayReach(self, other);
      await this.available(self, other);
    }
    const { conversation } = await this.conversations.open(self, other);
    return this.one(user, conversation.id);
  }

  /** One of the user's conversations, as their lists show it. */
  async one(user: User, conversationId: string): Promise<ConversationView> {
    const [view] = await this.views([
      await this.conversations.row(conversationId, user.actorId),
    ]);
    if (!view) throw conversationNotFound();
    return view;
  }

  async list(
    user: User,
    { list, cursor, limit }: ConversationListQuery,
  ): Promise<ConversationPage> {
    const page = await this.conversations.list(user.actorId, list, {
      cursor,
      limit,
    });
    return {
      items: await this.views(page.items),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * Accepts the request someone sent the user. From another server, what
   * they sent while it was declined is moved past right away, and what
   * was missed otherwise is asked for, without the answer waiting.
   */
  async accept(user: User, conversationId: string): Promise<ConversationView> {
    const self = await this.self(user);
    const conversation = await this.conversations.accept(conversationId, self);
    const { other } = await this.conversations.find(conversationId, self.id);
    if (other.domain !== null) void this.catchUp.run(conversation, self, other);
    return this.one(user, conversationId);
  }

  /** Declines the request someone sent the user. */
  async decline(user: User, conversationId: string): Promise<void> {
    await this.conversations.decline(conversationId, await this.self(user));
  }

  async blocks(user: User, query: BlockListQuery): Promise<BlockList> {
    const page = await this.conversations.blocks(user.actorId, query);
    const summaries = await this.profiles.summaries(
      page.items.map((block) => block.blockedActorId),
    );
    return {
      items: page.items.flatMap((block) => {
        const actor = summaries.get(block.blockedActorId);
        return actor ? [{ actor, createdAt: block.createdAt }] : [];
      }),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * Blocks someone, also someone the user never talked to: a person on
   * another server is asked of it once, to know who they are. On a server
   * this one blocks, nothing is asked: someone known here is blocked as
   * known, so the block holds once that server is unblocked.
   */
  async block(user: User, handle: string): Promise<void> {
    const person = await this.people
      .find(user, handle, 'resolve', blockSelf)
      .catch(async (error: unknown) => {
        if (
          !(error instanceof AppException) ||
          error.errorCode !== 'FEDERATION_DOMAIN_BLOCKED'
        )
          throw error;
        return this.people
          .find(user, handle, 'known', blockSelf)
          .catch(() => Promise.reject(error));
      });
    await this.conversations.block(await this.self(user), person);
  }

  /**
   * Takes a block back. Whoever is blocked is known here already. What
   * someone on another server sent meanwhile is moved past right away,
   * without the answer waiting.
   */
  async unblock(user: User, handle: string): Promise<void> {
    const person = await this.people.find(user, handle, 'known', blockSelf);
    const self = await this.self(user);
    await this.conversations.unblock(self, person);
    if (person.domain === null) return;
    const conversation = await this.conversations.between(self.id, person.id);
    if (conversation) void this.catchUp.run(conversation, self, person);
  }

  unread(user: User): Promise<UnreadMessages> {
    return this.conversations.unread(user.actorId);
  }

  /**
   * The conversation's chat keys, each with its creator's record of the
   * version it is signed under, and the user's marks about the other
   * person. It needs only that the user is in the conversation, so
   * history stays checkable after a block or new keys. Keys that
   * messages from another server name and that are not here are asked of
   * that server first (`fetchMissingKeys()`).
   */
  async keys(user: User, conversationId: string): Promise<ChatKeyList> {
    const { conversation, other } = await this.conversations.find(
      conversationId,
      user.actorId,
    );
    const self = await this.self(user);
    if (other.domain !== null)
      await within(
        REMOTE_WAIT_MS,
        this.fetchMissingKeys(conversation, self, other),
      );
    const [keys, marks, missingKeyIds] = await Promise.all([
      this.conversations.keys(conversationId),
      this.accounts.marksAbout(self.id, other.id),
      this.conversations.missingKeyIds(conversationId),
    ]);
    return {
      items: await Promise.all(
        keys.map((key) => this.keyView(key, [self, other])),
      ),
      marks,
      missingKeyIds,
    };
  }

  async addKey(
    user: User,
    conversationId: string,
    { envelope }: AddKeyInput,
  ): Promise<{ key: ChatKeyView; created: boolean }> {
    const self = await this.self(user);
    const { other } = await this.conversations.find(conversationId, self.id);
    await this.people.mayReach(self, other);
    // The wraps are checked against the keys their server has for them
    // now, or had minutes ago. None there for the user changes nothing
    // here: what is stored is gone by, as for someone who blocked them.
    if (other.domain !== null) await this.remoteRecord(self, other);
    const { key, created } = await this.conversations.addKey(
      conversationId,
      self,
      envelope,
    );
    return { key: await this.keyView(key, [self, other]), created };
  }

  async page(
    user: User,
    conversationId: string,
    query: MessagePageQuery,
  ): Promise<MessagePage> {
    const self = await this.self(user);
    const { conversation, other } = await this.conversations.find(
      conversationId,
      self.id,
    );
    // Opening the chat, or looking for what is new; not loading upwards.
    if (other.domain !== null && query.before === undefined)
      await within(REMOTE_WAIT_MS, this.catchUp.run(conversation, self, other));
    const { items, hasMore } = await this.conversations.page(
      conversationId,
      self.id,
      query,
    );
    const ids = items.map((message) => message.id);
    const [files, reactions] = await Promise.all([
      this.conversations.attachmentsOf(ids),
      this.reactions.ofMessages(ids, self.id),
    ]);
    return {
      items: items.map((message) =>
        this.messageView(
          message,
          self,
          other,
          files.get(message.id),
          reactions.get(message.id),
        ),
      ),
      hasMore,
    };
  }

  async send(
    user: User,
    conversationId: string,
    input: SendMessageInput,
  ): Promise<{ message: MessageView; created: boolean }> {
    const self = await this.self(user);
    const { other } = await this.conversations.find(conversationId, self.id);
    await this.people.mayReach(self, other);
    // Their record read again once the one kept is old: if they started
    // over, a chat key wrapped to their old keys is refused, and the
    // device warns and makes a new one, rather than send what they
    // can't open. Their server out of reach: the one kept goes on.
    if (other.domain !== null)
      await this.remoteRecord(self, other).catch((error: unknown) => {
        if (!(error instanceof AppException)) throw error;
      });
    const { retention, ...rest } = input;
    const { message, created } = await this.conversations.send(
      conversationId,
      self,
      { ...rest, retentionMinutes: retention },
    );
    // A send repeated after a lost answer: the message may have reactions by now.
    const [files, reactions] = await Promise.all([
      this.conversations.attachmentsOf([message.id]),
      created
        ? new Map<string, StoredReaction[]>()
        : this.reactions.ofMessages([message.id], self.id),
    ]);
    return {
      message: this.messageView(
        message,
        self,
        other,
        files.get(message.id),
        reactions.get(message.id),
      ),
      created,
    };
  }

  /** Keeps an encrypted file for a message the user is about to send. */
  async upload(
    user: User,
    conversationId: string,
    file: { buffer: Buffer } | undefined,
  ): Promise<MessageAttachmentView> {
    if (!file) throw uploadRequired();
    return attachmentView(
      await this.conversations.upload(
        conversationId,
        await this.self(user),
        file.buffer,
      ),
    );
  }

  /**
   * Where the user's device downloads a file of the conversation: always
   * from this server. A file that is still on its sender's server only
   * is fetched from there first, and kept.
   */
  async attachmentLink(
    user: User,
    conversationId: string,
    attachmentId: string,
  ): Promise<AttachmentLink> {
    const file = await this.conversations.attachment(
      conversationId,
      attachmentId,
      user.actorId,
    );
    const storageKey =
      file.storageKey ?? (await this.fetchFile(user, conversationId, file));
    return { url: this.files.link(storageKey), size: file.byteSize };
  }

  /** The user reacts to a message, or changes their reaction. */
  async react(
    user: User,
    conversationId: string,
    messageId: string,
    input: ReactToMessageInput,
  ): Promise<MessageReactionList> {
    const self = await this.self(user);
    const { other } = await this.conversations.find(conversationId, self.id);
    await this.people.mayReach(self, other);
    return this.reactionList(
      self,
      await this.reactions.react(conversationId, messageId, self, input),
    );
  }

  /** Takes the user's reaction to a message back. */
  async unreact(
    user: User,
    conversationId: string,
    messageId: string,
  ): Promise<MessageReactionList> {
    const self = await this.self(user);
    return this.reactionList(
      self,
      await this.reactions.unreact(conversationId, messageId, self),
    );
  }

  /** The reactions to a message the user sees. */
  async reactionsOf(
    user: User,
    conversationId: string,
    messageId: string,
  ): Promise<MessageReactionList> {
    const self = await this.self(user);
    return this.reactionList(
      self,
      await this.reactions.list(conversationId, messageId, self.id),
    );
  }

  async remove(
    user: User,
    conversationId: string,
    messageId: string,
  ): Promise<void> {
    await this.conversations.remove(
      conversationId,
      messageId,
      await this.self(user),
    );
  }

  markRead(
    user: User,
    conversationId: string,
    { upTo }: MarkReadInput,
  ): Promise<void> {
    return this.conversations.markRead(conversationId, user.actorId, upTo);
  }

  private async self(user: User): Promise<Actor> {
    const actor = await this.actors.findById(user.actorId);
    if (!actor) throw conversationNotFound();
    return actor;
  }

  /**
   * Asks the server of `other` for chat keys that messages of theirs
   * name and that are not here, a few at a time: one may come late, or
   * be lost with a request that failed. A few picked at random, so keys
   * that never come don't keep the others from being asked for. Stops at
   * the first that server does not answer. Never throws.
   */
  private async fetchMissingKeys(
    conversation: Conversation,
    self: Actor,
    other: Actor,
  ): Promise<void> {
    try {
      // Nothing is asked in the name of someone other servers can't see,
      // unless of a friend of theirs (`reaches()`).
      if (!(await this.people.reaches(self, other))) return;
      const missing = await this.conversations.missingKeyIds(conversation.id);
      for (const keyId of someOf(missing, MISSING_KEYS_ASKED))
        await this.remoteMessages.fetchKey(conversation, self, other, keyId);
    } catch (error) {
      // A server that can't be reached is asked again with the next request.
      if (!(error instanceof AppException))
        logFailure(this.logger, 'Fetching chat keys failed', error);
    }
  }

  /**
   * This server's copy of a file that is on its sender's server: asked
   * for there in the user's name, checked against the size its message
   * announced, stored, and its place kept. When two requests fetch the
   * same file, the copy of the second is deleted again.
   */
  private async fetchFile(
    user: User,
    conversationId: string,
    file: MessageAttachment,
  ): Promise<string> {
    const self = await this.self(user);
    const { other } = await this.conversations.find(conversationId, self.id);
    if (
      file.remoteId === null ||
      file.uploaderActorId !== other.id ||
      !(await this.people.reaches(self, other))
    )
      throw attachmentUnavailable();
    let bytes: Buffer | null;
    try {
      bytes = await this.remote.file(self, other, file.remoteId, file.byteSize);
    } catch (error) {
      if (error instanceof AppException) throw attachmentUnavailable();
      throw error;
    }
    if (!bytes) throw attachmentUnavailable();
    const storageKey = await this.files.put(bytes);
    if (await this.conversations.keepFetched(file.id, storageKey))
      return storageKey;
    // Another request was first, or the message went meanwhile.
    await this.files.delete([storageKey]);
    const kept = await this.conversations.attachment(
      conversationId,
      file.id,
      self.id,
    );
    if (kept.storageKey === null) throw attachmentUnavailable();
    return kept.storageKey;
  }

  /**
   * The person's current record, if `self` is to be answered one: none of
   * someone who blocked them. One on another server is as their server
   * answers `self` (`remoteRecord()`).
   */
  private async available(self: Actor, person: Actor): Promise<E2eeAccount> {
    if (await this.conversations.isBlocked(person.id, self.id))
      throw notAvailable();
    const record =
      person.domain === null
        ? await this.accounts.current(person.id)
        : await this.remoteRecord(self, person);
    if (!record) throw notAvailable();
    return record;
  }

  /**
   * The current record of a person on another server: the one stored
   * while it is fresh, else what their server answers `self` now, which
   * is kept. `null` when their server has none for `self`: it is not
   * Pletyvo, they never turned messages on, or they blocked `self`; what
   * is stored stays, for the others here it is answered to. When their
   * server can't be reached, the stored one is gone by, and without one
   * that is the error.
   */
  private async remoteRecord(
    self: Actor,
    person: Actor,
  ): Promise<E2eeAccount | null> {
    const stored = await this.accounts.current(person.id);
    if (
      stored?.fetchedAt &&
      this.clock.now() - stored.fetchedAt.getTime() < REMOTE_RECORD_FRESH_MS
    )
      return stored;
    let record: AccountRecordInput | null;
    try {
      record = await this.remote.keyRecord(self, person);
    } catch (error) {
      if (stored) return stored;
      throw error;
    }
    if (!record) return null;
    await this.accounts.storeRemote(person, record);
    // The highest version known, which is this one unless their server
    // went back to an older one.
    return this.accounts.current(person.id);
  }

  private async views(rows: ConversationRow[]): Promise<ConversationView[]> {
    const summaries = await this.profiles.summaries(
      rows.map((row) => row.otherActorId),
    );
    return rows.flatMap((row) => {
      const other = summaries.get(row.otherActorId);
      if (!other) return [];
      return {
        id: row.conversation.id,
        with: other,
        state: row.state,
        blockedByMe: row.blockedByMe,
        lastMessageId: row.lastMessageId,
        lastMessageAt: row.lastMessageAt,
        unreadCount: row.unreadCount,
        messageRetention: formatRetention(
          row.conversation.messageRetentionMinutes,
        ),
        createdAt: row.conversation.createdAt,
      };
    });
  }

  private async keyView(
    key: ConversationKey,
    people: readonly Actor[],
  ): Promise<ChatKeyView> {
    const creator = people.find((actor) => actor.id === key.creatorActorId);
    const record =
      creator &&
      (await this.accounts.version(creator.id, key.creatorKeyVersion));
    return {
      envelope: key.envelope,
      creatorRecord:
        creator && record
          ? this.accounts.recordView(record, creator.uri)
          : null,
    };
  }

  private reactionList(
    self: Actor,
    reactions: StoredReaction[],
  ): MessageReactionList {
    return { items: reactions.map((reaction) => reactionView(reaction, self)) };
  }

  private messageView(
    message: Message,
    self: Actor,
    other: Actor,
    files: MessageAttachment[] = [],
    reactions: StoredReaction[] = [],
  ): MessageView {
    const mine = message.senderActorId === self.id;
    return {
      id: message.id,
      conversationId: message.conversationId,
      senderUri: mine ? self.uri : other.uri,
      mine,
      clientId: message.clientId,
      keyId: message.keyId,
      ciphertext: message.ciphertext?.toString('base64url') ?? null,
      attachments: files.map(attachmentView),
      createdAt: message.createdAt,
      deletedAt: message.deletedAt,
      expiresAt: message.expiresAt,
      retention:
        message.retentionMinutes === null
          ? null
          : formatRetention(message.retentionMinutes),
      reactions: reactions.map((reaction) => reactionView(reaction, self)),
    };
  }
}

function reactionView(
  reaction: StoredReaction,
  self: Actor,
): MessageReactionView {
  return {
    actorUri: reaction.actorUri,
    mine: reaction.actorId === self.id,
    keyId: reaction.keyId,
    ciphertext: reaction.ciphertext.toString('base64url'),
    publishedAt: reaction.publishedAt,
  };
}

/**
 * Waits for `work`, which never rejects, for `ms` at most: after that it
 * goes on by itself.
 */
async function within(ms: number, work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([work, late]);
  clearTimeout(timer);
}

function attachmentView(file: MessageAttachment): MessageAttachmentView {
  return { id: file.id, ref: file.remoteId ?? file.id, size: file.byteSize };
}
