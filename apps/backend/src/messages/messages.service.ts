import { Injectable } from '@nestjs/common';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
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
import { E2eeAccounts } from '../e2ee/e2ee-accounts.service.js';
import { notAvailable, setupRequired } from '../e2ee/e2ee.errors.js';
import type { TrustMarkInput } from '../e2ee/e2ee.schemas.js';
import type { KeyRecordView } from '../e2ee/e2ee.views.js';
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
 * The client API of encrypted messages: who the signed-in user is and may
 * reach, and what they are answered. The rules of conversations
 * themselves are ConversationsService's; the keys are E2eeAccounts'.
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
  ) {}

  /**
   * Someone's current key record, and the user's marks about them. No
   * record is answered for someone who blocked the user, as if they had
   * never turned messages on: a block is not told.
   */
  async keyRecord(user: User, handle: string): Promise<KeyRecordView> {
    const person = await this.people.find(user, handle, 'resolve');
    const record = await this.available(user, person);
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
    if (!existing) await this.available(user, other);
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

  /** The person's current record, if the user is to be answered one. */
  private async available(user: User, person: Actor) {
    const record = await this.accounts.current(person.id);
    if (
      !record ||
      (await this.conversations.isBlocked(person.id, user.actorId))
    )
      throw notAvailable();
    return record;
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
