import { Injectable } from '@nestjs/common';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { Clock } from '../common/clock.js';
import type { ConversationKey } from '../conversations/conversation-key.entity.js';
import {
  attachmentUnavailable,
  blockSelf,
  conversationNotFound,
  uploadRequired,
} from '../conversations/conversation.errors.js';
import {
  type ConversationRow,
  ConversationsService,
} from '../conversations/conversations.service.js';
import type { MessageAttachment } from '../conversations/message-attachment.entity.js';
import type { Message } from '../conversations/message.entity.js';
import type { E2eeAccount } from '../e2ee/e2ee-account.entity.js';
import { E2eeAccounts } from '../e2ee/e2ee-accounts.service.js';
import { notAvailable, setupRequired } from '../e2ee/e2ee.errors.js';
import type {
  AccountRecordInput,
  TrustMarkInput,
} from '../e2ee/e2ee.schemas.js';
import type { KeyRecordView } from '../e2ee/e2ee.views.js';
import { RemoteE2ee } from '../federation/remote-e2ee.js';
import { OpaqueFiles } from '../media/opaque-files.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { User } from '../users/user.entity.js';
import { MessagePeople } from './message-people.js';
import type {
  AddKeyInput,
  BlockListQuery,
  ConversationListQuery,
  MarkReadInput,
  MessagePageQuery,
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
 * The client API of encrypted messages: who the signed-in user is and may
 * reach, and what they are answered. The rules of conversations
 * themselves are ConversationsService's; the keys are E2eeAccounts'. The
 * key record of a person on another server is read from that server here
 * (RemoteE2ee), in the user's name, and kept.
 */
@Injectable()
export class MessagesService {
  constructor(
    private readonly conversations: ConversationsService,
    private readonly accounts: E2eeAccounts,
    private readonly people: MessagePeople,
    private readonly actors: ActorsService,
    private readonly profiles: ProfilesService,
    private readonly files: OpaqueFiles,
    private readonly remote: RemoteE2ee,
    private readonly clock: Clock,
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

  /** Accepts the request someone sent the user. */
  async accept(user: User, conversationId: string): Promise<ConversationView> {
    await this.conversations.accept(conversationId, await this.self(user));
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
   * another server is asked of it once, to know who they are.
   */
  async block(user: User, handle: string): Promise<void> {
    const person = await this.people.find(user, handle, 'resolve', blockSelf);
    await this.conversations.block(await this.self(user), person);
  }

  /** Takes a block back. Whoever is blocked is known here already. */
  async unblock(user: User, handle: string): Promise<void> {
    const person = await this.people.find(user, handle, 'known', blockSelf);
    await this.conversations.unblock(await this.self(user), person);
  }

  unread(user: User): Promise<UnreadMessages> {
    return this.conversations.unread(user.actorId);
  }

  /**
   * The conversation's chat keys, each with its creator's record of the
   * version it is signed under, and the user's marks about the other
   * person. It needs only that the user is in the conversation, so
   * history stays checkable after a block or new keys.
   */
  async keys(user: User, conversationId: string): Promise<ChatKeyList> {
    const { other } = await this.conversations.find(
      conversationId,
      user.actorId,
    );
    const self = await this.self(user);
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
    const { other } = await this.conversations.find(conversationId, self.id);
    const { items, hasMore } = await this.conversations.page(
      conversationId,
      self.id,
      query,
    );
    const files = await this.conversations.attachmentsOf(
      items.map((message) => message.id),
    );
    return {
      items: items.map((message) =>
        this.messageView(message, self, other, files.get(message.id)),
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
    const { message, created } = await this.conversations.send(
      conversationId,
      self,
      input,
    );
    const files = await this.conversations.attachmentsOf([message.id]);
    return {
      message: this.messageView(message, self, other, files.get(message.id)),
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

  /** Where the user's device downloads a file of the conversation. */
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
    // Still on its sender's server only.
    if (file.storageKey === null) throw attachmentUnavailable();
    return { url: this.files.link(file.storageKey), size: file.byteSize };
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

  private messageView(
    message: Message,
    self: Actor,
    other: Actor,
    files: MessageAttachment[] = [],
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
    };
  }
}

function attachmentView(file: MessageAttachment): MessageAttachmentView {
  return { id: file.id, ref: file.remoteId ?? file.id, size: file.byteSize };
}
