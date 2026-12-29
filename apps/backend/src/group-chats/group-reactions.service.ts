import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In } from 'typeorm';
import { ActivityLog } from '../common/activity-log.js';
import { Clock } from '../common/clock.js';
import type { Viewer } from '../common/viewer.js';
import { messageNotFound } from '../conversations/conversation.errors.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import { GroupChatKey } from './group-chat.entity.js';
import { groupStale } from './group-chat.errors.js';
import type { ReactInGroupInput } from './group-chat.schemas.js';
import type { GroupReactionList } from './group-chat.views.js';
import { GroupChatReaction } from './group-chat-reaction.entity.js';
import { GroupRoster } from './group-roster.service.js';

/**
 * Reactions to messages of group chats: one emoji per person and message,
 * signed and encrypted on the device. They count as nothing unread and
 * are pushed to nobody; the open tabs of those who see the message hear
 * of them.
 */
@Injectable()
export class GroupReactions {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly roster: GroupRoster,
    private readonly profiles: ProfilesService,
    private readonly clock: Clock,
    private readonly activity: ActivityLog,
  ) {}

  /** The user reacts, or changes their reaction, under a key of the members there are now. */
  async react(
    user: Viewer,
    chatId: string,
    messageId: string,
    { keyId, ciphertext }: ReactInGroupInput,
  ): Promise<GroupReactionList> {
    await this.roster.settle(chatId);
    const actorIds = await this.db.transaction(async (tx) => {
      const { chat, members } = await this.roster.lock(
        tx,
        chatId,
        user.actorId,
      );
      await this.message(user, chatId, messageId, tx);
      if (
        !(await tx.existsBy(GroupChatKey, {
          id: keyId,
          chatId,
          roster: chat.roster,
        }))
      )
        throw groupStale();
      await tx.upsert(
        GroupChatReaction,
        {
          messageId,
          actorId: user.actorId,
          keyId,
          ciphertext,
          reactedAt: new Date(this.clock.now()),
        },
        ['messageId', 'actorId'],
      );
      const actorIds = this.roster.seeing(members, messageId);
      await this.roster.pass(tx, chat, actorIds, {
        what: 'reacted',
        messageId,
      });
      return actorIds;
    });
    this.told(user, chatId, messageId, actorIds, 'message.reacted');
    return this.list(user, chatId, messageId);
  }

  /** Takes the user's reaction back; none to take back changes nothing. */
  async unreact(
    user: Viewer,
    chatId: string,
    messageId: string,
  ): Promise<GroupReactionList> {
    const actorIds = await this.db.transaction(async (tx) => {
      const { chat, members } = await this.roster.lock(
        tx,
        chatId,
        user.actorId,
      );
      await this.message(user, chatId, messageId, tx);
      const taken = await tx.delete(GroupChatReaction, {
        messageId,
        actorId: user.actorId,
      });
      if (!taken.affected) return null;
      const actorIds = this.roster.seeing(members, messageId);
      await this.roster.pass(tx, chat, actorIds, {
        what: 'reacted',
        messageId,
      });
      return actorIds;
    });
    if (actorIds)
      this.told(user, chatId, messageId, actorIds, 'message.unreacted');
    return this.list(user, chatId, messageId);
  }

  async list(
    user: Viewer,
    chatId: string,
    messageId: string,
  ): Promise<GroupReactionList> {
    await this.message(user, chatId, messageId);
    const rows = (await this.ofMessages([messageId])).get(messageId) ?? [];
    const people = await this.profiles.summaries(
      rows.map((row) => row.actorId),
    );
    return {
      items: rows.map((row) => reactionView(row, user.actorId, people)),
      people: [...people.values()],
    };
  }

  /** The reactions to each of the messages that has any, oldest first. */
  async ofMessages(
    messageIds: readonly string[],
  ): Promise<Map<string, GroupChatReaction[]>> {
    const byMessage = new Map<string, GroupChatReaction[]>();
    if (messageIds.length === 0) return byMessage;
    const rows = await this.db.getRepository(GroupChatReaction).find({
      where: { messageId: In([...messageIds]) },
      order: { reactedAt: 'ASC', actorId: 'ASC' },
    });
    for (const row of rows)
      byMessage.set(row.messageId, [
        ...(byMessage.get(row.messageId) ?? []),
        row,
      ]);
    return byMessage;
  }

  /** Throws unless it is a message the user sees that is not deleted. */
  private async message(
    user: Viewer,
    chatId: string,
    messageId: string,
    tx: EntityManager = this.db.manager,
  ): Promise<void> {
    const visible = await this.roster.visible(user.actorId, chatId, tx);
    if (
      !(await visible
        .andWhere(`g.id = :messageId AND g.kind = 'message'`, { messageId })
        .andWhere('g.deleted_at IS NULL')
        .getExists())
    )
      throw messageNotFound();
  }

  private told(
    user: Viewer,
    chatId: string,
    messageId: string,
    actorIds: string[],
    event: 'message.reacted' | 'message.unreacted',
  ): void {
    this.activity.record(event, {
      userId: user.id ?? undefined,
      conversationId: chatId,
      messageId,
    });
    this.roster.tell({ chatId, actorIds, what: 'reacted', messageId });
  }
}

export function reactionView(
  row: GroupChatReaction,
  viewerActorId: string,
  people: ReadonlyMap<string, { url: string | null }>,
): GroupReactionList['items'][number] {
  return {
    actorUri: people.get(row.actorId)?.url ?? '',
    mine: row.actorId === viewerActorId,
    keyId: row.keyId,
    ciphertext: row.ciphertext.toString('base64url'),
    publishedAt: row.reactedAt,
  };
}
