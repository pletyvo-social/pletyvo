import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { Outbox } from '@nestjs/outbox';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  DataSource,
  type EntityManager,
  In,
  type SelectQueryBuilder,
} from 'typeorm';
import { Clock } from '../common/clock.js';
import { newIdAfter } from '../common/ids.js';
import type { Env } from '../config/env.schema.js';
import { Block } from '../conversations/block.entity.js';
import {
  E2EE_KEYS_REPLACED,
  E2eeAccounts,
  type KeysReplacedEvent,
} from '../e2ee/e2ee-accounts.service.js';
import {
  type GroupChatPassed,
  groupChatPassed,
} from '../federation/federation-outbox.js';
import {
  GroupChat,
  GroupChatMember,
  GroupChatMessage,
  type GroupLineKind,
} from './group-chat.entity.js';
import { groupUnavailable } from './group-chat.errors.js';
import { GROUP_CHAT_TOLD, type GroupChatNotice } from './group-chat.events.js';
import type { GroupDepartureInput } from './group-chat.schemas.js';

/** A chat locked for one change, with everyone in it or invited. */
export interface LockedChat {
  chat: GroupChat;
  people: GroupChatMember[];
  /** Those who are in: `people` without the invited ones. */
  members: GroupChatMember[];
  me: GroupChatMember;
}

/**
 * Who is in a group chat, and the number of that list: what every change
 * to a chat goes through.
 */
@Injectable()
export class GroupRoster {
  private readonly logger = new Logger(GroupRoster.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly accounts: E2eeAccounts,
    private readonly config: ConfigService<Env, true>,
    private readonly clock: Clock,
    private readonly events: EventEmitter2,
    private readonly outbox: Outbox<EntityManager>,
  ) {}

  /** How long messages are kept, in minutes; 0: for good. */
  get retentionMinutes(): number {
    return this.config.get('DEFAULT_MESSAGE_RETENTION', { infer: true });
  }

  /**
   * Locks the chat for `actorId`'s change, until the transaction ends: one
   * change at a time. `invited` lets in someone who has not joined.
   */
  async lock(
    tx: EntityManager,
    chatId: string,
    actorId: string,
    { invited = false } = {},
  ): Promise<LockedChat> {
    const chat = await tx.findOne(GroupChat, {
      where: { id: chatId },
      lock: { mode: 'for_no_key_update' },
    });
    if (!chat) throw groupUnavailable();
    const people = await tx.findBy(GroupChatMember, { chatId });
    const me = people.find((one) => one.actorId === actorId);
    if (!me || (me.state === 'invited' && !invited)) throw groupUnavailable();
    return {
      chat,
      people,
      members: people.filter((one) => one.state === 'member'),
      me,
    };
  }

  /** The user's own row; throws unless they are in the chat. */
  async member(
    actorId: string,
    chatId: string,
    tx: EntityManager = this.db.manager,
  ): Promise<GroupChatMember> {
    const me = await tx.findOneBy(GroupChatMember, {
      chatId,
      actorId,
      state: 'member',
    });
    if (!me) throw groupUnavailable();
    return me;
  }

  /** The messages and lines (`g`) a member sees: from when they joined on, in time. */
  async visible(
    actorId: string,
    chatId: string,
    tx: EntityManager = this.db.manager,
  ): Promise<SelectQueryBuilder<GroupChatMessage>> {
    const { joinedAfter } = await this.member(actorId, chatId, tx);
    const query = tx
      .createQueryBuilder(GroupChatMessage, 'g')
      .where('g.chat_id = :chatId', { chatId })
      .andWhere('(g.expires_at IS NULL OR g.expires_at > :now)', {
        now: new Date(this.clock.now()),
      });
    if (joinedAfter) query.andWhere('g.id > :joinedAfter', { joinedAfter });
    return query;
  }

  /** Those of the members who see the message: it was written after they joined. */
  seeing(members: readonly GroupChatMember[], messageId: string): string[] {
    return members
      .filter(({ joinedAfter }) => !joinedAfter || joinedAfter < messageId)
      .map((one) => one.actorId);
  }

  /** The list of members changed: keys made before take no more messages. */
  async changed(tx: EntityManager, chat: GroupChat): Promise<void> {
    chat.roster += 1;
    await tx.update(GroupChat, { id: chat.id }, { roster: chat.roster });
  }

  /** The newest id in the chat, for the next one to follow. */
  async newest(tx: EntityManager, chatId: string): Promise<string | null> {
    const row = await tx.findOne(GroupChatMessage, {
      select: { id: true },
      where: { chatId },
      order: { id: 'DESC' },
    });
    return row?.id ?? null;
  }

  expiresAt(): Date | null {
    const minutes = this.retentionMinutes;
    return minutes ? new Date(this.clock.now() + minutes * 60_000) : null;
  }

  /** Adds a line about the group, among its messages. */
  async line(
    tx: EntityManager,
    chatId: string,
    line: {
      kind: GroupLineKind;
      senderId: string;
      subjectId?: string;
      proof?: GroupDepartureInput;
    },
  ): Promise<string> {
    const id = newIdAfter(await this.newest(tx, chatId));
    await tx.insert(GroupChatMessage, {
      id,
      chatId,
      ...line,
      expiresAt: this.expiresAt(),
    });
    return id;
  }

  /**
   * In the change's transaction: what tells the servers of those people
   * who are of another one (GroupChatNotices). `tell()` is for this
   * server's.
   */
  async pass(
    tx: EntityManager,
    { id: chatId, groupId, ownerId }: GroupChat,
    actorIds: readonly string[],
    what: Omit<GroupChatPassed, 'chatId' | 'groupId' | 'ownerId' | 'actorIds'>,
  ): Promise<void> {
    const rows = await tx.query<{ domain: string; ids: string[] }[]>(
      `SELECT domain, array_agg(id) AS ids FROM actors
        WHERE id = ANY($1) AND domain IS NOT NULL GROUP BY domain`,
      [actorIds],
    );
    if (rows.length > 0)
      await this.outbox.add(
        tx,
        rows.map(({ domain, ids }) =>
          groupChatPassed(domain, {
            chatId,
            groupId,
            ownerId,
            actorIds: ids,
            ...what,
          }),
        ),
      );
  }

  /**
   * Whom of the chat's people to tell what changes in it: not those
   * invited who blocked the owner, who never learn that there is a chat.
   */
  async toTell(
    tx: EntityManager,
    chat: GroupChat,
    people: readonly GroupChatMember[],
  ): Promise<string[]> {
    const invited = people
      .filter((one) => one.state === 'invited')
      .map((one) => one.actorId);
    const blocks = invited.length
      ? await tx.findBy(Block, {
          blockerActorId: In(invited),
          blockedActorId: chat.ownerId,
        })
      : [];
    const unaware = new Set(blocks.map((block) => block.blockerActorId));
    return people
      .map((one) => one.actorId)
      .filter((actorId) => !unaware.has(actorId));
  }

  /** Once the change is committed. */
  tell(notice: GroupChatNotice): void {
    // Another server may be waiting for what `pass()` recorded.
    this.outbox.notify();
    this.events.emit(GROUP_CHAT_TOLD, notice);
  }

  /**
   * Takes out whose keys were replaced since they joined or were invited:
   * nothing in the chat is for their new ones, and the owner's word was
   * for the old. The owner stays, with the new keys. Right after the
   * change (`keysReplaced`), and before anything that depends on it.
   */
  async settle(chatId: string): Promise<void> {
    const [replaced] = await this.db.query<unknown[]>(
      `SELECT 1 FROM group_chat_members m
        WHERE m.chat_id = $1 AND NOT EXISTS (
          SELECT 1 FROM e2ee_accounts a
           WHERE a.actor_id = m.actor_id AND a.key_version = m.key_version AND a.current)
        LIMIT 1`,
      [chatId],
    );
    if (!replaced) return;
    const actorIds = await this.db.transaction(async (tx) => {
      const chat = await tx.findOne(GroupChat, {
        where: { id: chatId },
        lock: { mode: 'for_no_key_update' },
      });
      if (!chat) return [];
      const people = await tx.findBy(GroupChatMember, { chatId });
      const versions = await this.accounts.currentVersions(
        people.map((one) => one.actorId),
        tx,
      );
      let left = false;
      for (const { actorId, keyVersion, state } of people) {
        const current = versions.get(actorId);
        if (current === keyVersion) continue;
        if (actorId === chat.ownerId) {
          if (!current) continue;
          await tx.update(
            GroupChatMember,
            { chatId, actorId },
            { keyVersion: current },
          );
        } else await tx.delete(GroupChatMember, { chatId, actorId });
        if (state === 'invited') continue;
        await this.line(tx, chatId, { kind: 'new_keys', senderId: actorId });
        left = true;
      }
      if (left) await this.changed(tx, chat);
      await this.pass(
        tx,
        chat,
        people.map((one) => one.actorId),
        { what: 'changed' },
      );
      return this.toTell(tx, chat, people);
    });
    this.tell({ chatId, actorIds, what: 'changed' });
  }

  /** `settle()` for every chat someone is in or invited to. */
  async settleAll(actorId: string): Promise<void> {
    const rows = await this.db.getRepository(GroupChatMember).find({
      select: { chatId: true },
      where: { actorId },
    });
    for (const { chatId } of rows) await this.settle(chatId);
  }

  @OnEvent(E2EE_KEYS_REPLACED)
  async keysReplaced({ actorId }: KeysReplacedEvent): Promise<void> {
    try {
      await this.settleAll(actorId);
    } catch (error) {
      this.logger.error(
        'Taking a person with new keys out of their group chats failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
