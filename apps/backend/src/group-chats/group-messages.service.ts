import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull } from 'typeorm';
import { ActivityLog } from '../common/activity-log.js';
import { Clock } from '../common/clock.js';
import { newIdAfter } from '../common/ids.js';
import type { Viewer } from '../common/viewer.js';
import { messageNotFound } from '../conversations/conversation.errors.js';
import type {
  MarkReadInput,
  MessagePageQuery,
} from '../messages/message.schemas.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { ActorSummary } from '../profiles/profile.views.js';
import {
  GroupChatKey,
  GroupChatMember,
  GroupChatMessage,
} from './group-chat.entity.js';
import { groupStale } from './group-chat.errors.js';
import type { SendGroupMessageInput } from './group-chat.schemas.js';
import type { GroupMessagePage, GroupMessageView } from './group-chat.views.js';
import { GroupChatReaction } from './group-chat-reaction.entity.js';
import { GroupFiles } from './group-files.service.js';
import { GroupReactions, reactionView } from './group-reactions.service.js';
import { GroupRoster } from './group-roster.service.js';

/** What is written in group chats. */
@Injectable()
export class GroupMessagesService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly roster: GroupRoster,
    private readonly profiles: ProfilesService,
    private readonly files: GroupFiles,
    private readonly reactions: GroupReactions,
    private readonly clock: Clock,
    private readonly activity: ActivityLog,
  ) {}

  /** What the user sees of the chat, from when they joined on, by page. */
  async page(
    user: Viewer,
    chatId: string,
    { before, after, limit }: MessagePageQuery,
  ): Promise<GroupMessagePage> {
    const query = (await this.roster.visible(user.actorId, chatId)).take(
      limit + 1,
    );
    if (after)
      query.andWhere('g.id > :after', { after }).orderBy('g.id', 'ASC');
    else query.orderBy('g.id', 'DESC');
    if (before) query.andWhere('g.id < :before', { before });
    const rows = await query.getMany();
    const shown = rows.slice(0, limit);
    const ids = shown.map((row) => row.id);
    const [files, reactions] = await Promise.all([
      this.files.ofMessages(ids),
      this.reactions.ofMessages(ids),
    ]);
    const people = await this.profiles.summaries([
      ...shown.flatMap((row) => [row.senderId, row.subjectId ?? []].flat()),
      ...[...reactions.values()].flat().map((row) => row.actorId),
    ]);
    return {
      items: shown.map((row) => ({
        ...messageView(row, user.actorId, people, files.get(row.id)),
        reactions: (reactions.get(row.id) ?? []).map((one) =>
          reactionView(one, user.actorId, people),
        ),
      })),
      hasMore: rows.length > limit,
      people: [...people.values()],
    };
  }

  /** Stores a message under a key of the members there are now. */
  async send(
    user: Viewer,
    chatId: string,
    { clientId, keyId, ciphertext, attachmentIds }: SendGroupMessageInput,
  ): Promise<GroupMessageView> {
    await this.roster.settle(chatId);
    const senderId = user.actorId;
    const { message, members } = await this.db.transaction(async (tx) => {
      const { chat, members } = await this.roster.lock(tx, chatId, senderId);
      const repeated = await tx.findOneBy(GroupChatMessage, {
        chatId,
        senderId,
        clientId,
      });
      if (repeated) return { message: repeated, members: null };
      // One of the list before: who joined couldn't read it, or who left could.
      if (
        !(await tx.existsBy(GroupChatKey, {
          id: keyId,
          chatId,
          roster: chat.roster,
        }))
      )
        throw groupStale();
      const id = newIdAfter(await this.roster.newest(tx, chatId));
      await tx.insert(GroupChatMessage, {
        id,
        chatId,
        senderId,
        kind: 'message',
        clientId,
        keyId,
        ciphertext,
        expiresAt: this.roster.expiresAt(),
      });
      await this.files.take(tx, attachmentIds, {
        chatId,
        senderId,
        messageId: id,
      });
      await this.roster.pass(
        tx,
        chat,
        members.map((one) => one.actorId),
        { what: 'message', messageId: id, senderId },
      );
      return {
        message: await tx.findOneByOrFail(GroupChatMessage, { id }),
        members,
      };
    });
    if (members) {
      this.activity.record('group_chat.message_sent', {
        userId: user.id ?? undefined,
        conversationId: chatId,
        messageId: message.id,
      });
      this.roster.tell({
        chatId,
        actorIds: members.map((one) => one.actorId),
        what: 'message',
        messageId: message.id,
        senderActorId: senderId,
        push: members
          .filter((one) => !one.muted && one.actorId !== senderId)
          .map(({ actorId, preferenceId }) => ({ actorId, preferenceId })),
      });
    }
    return messageView(
      message,
      senderId,
      await this.profiles.summaries([senderId]),
      (await this.files.ofMessages([message.id])).get(message.id),
    );
  }

  /**
   * Deletes a message for everyone: its row stays, empty, so a device that
   * was away learns of it. Only who sent it may; again changes nothing.
   */
  async remove(user: Viewer, chatId: string, messageId: string): Promise<void> {
    const senderId = user.actorId;
    const actorIds = await this.db.transaction(async (tx) => {
      const { chat, members } = await this.roster.lock(tx, chatId, senderId);
      const mine = {
        id: messageId,
        chatId,
        senderId,
        kind: 'message' as const,
      };
      const emptied = await tx.update(
        GroupChatMessage,
        { ...mine, deletedAt: IsNull() },
        { ciphertext: null, deletedAt: new Date(this.clock.now()) },
      );
      if (!emptied.affected) {
        if (await tx.existsBy(GroupChatMessage, mine)) return null;
        throw messageNotFound();
      }
      // Its row stays, emptied: its reactions and files go with what it said.
      await tx.delete(GroupChatReaction, { messageId });
      await this.files.release(tx, messageId);
      const actorIds = this.roster.seeing(members, messageId);
      await this.roster.pass(tx, chat, actorIds, {
        what: 'deleted',
        messageId,
      });
      return actorIds;
    });
    if (!actorIds) return;
    await this.files.sweep();
    this.activity.record('message.deleted', {
      userId: user.id ?? undefined,
      conversationId: chatId,
      messageId,
    });
    this.roster.tell({ chatId, actorIds, what: 'deleted', messageId });
  }

  /** The user read up to a message they see. Never moves backwards. */
  async markRead(
    user: Viewer,
    chatId: string,
    { upTo }: MarkReadInput,
  ): Promise<void> {
    const seen = await this.roster.visible(user.actorId, chatId);
    if (!(await seen.andWhere('g.id = :upTo', { upTo }).getExists()))
      throw messageNotFound();
    const moved = await this.db
      .createQueryBuilder()
      .update(GroupChatMember)
      .set({ lastReadMessageId: upTo })
      .where({ chatId, actorId: user.actorId })
      .andWhere(
        '(last_read_message_id IS NULL OR last_read_message_id < :upTo)',
        { upTo },
      )
      .execute();
    if (moved.affected)
      this.roster.tell({
        chatId,
        actorIds: [user.actorId],
        what: 'read',
        upTo,
      });
  }
}

function messageView(
  row: GroupChatMessage,
  viewerActorId: string,
  people: ReadonlyMap<string, ActorSummary>,
  attachments: GroupMessageView['attachments'] = [],
): GroupMessageView {
  return {
    id: row.id,
    conversationId: row.chatId,
    senderUri: people.get(row.senderId)?.url ?? '',
    mine: row.senderId === viewerActorId,
    clientId: row.clientId,
    keyId: row.keyId,
    ciphertext: row.ciphertext?.toString('base64url') ?? null,
    attachments,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt,
    expiresAt: row.expiresAt,
    retention: null,
    reactions: [],
    event:
      row.kind === 'message'
        ? null
        : {
            kind: row.kind,
            subjectUri: row.subjectId
              ? (people.get(row.subjectId)?.url ?? null)
              : null,
            proof: row.proof,
          },
  };
}
