import { isDeepStrictEqual } from 'node:util';
import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { I18nKey } from '@nestjs/i18n';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, LessThanOrEqual } from 'typeorm';
import type { z } from 'zod';
import { Actor } from '../actors/actor.entity.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import { newId } from '../common/ids.js';
import type { Viewer } from '../common/viewer.js';
import { Block } from '../conversations/block.entity.js';
import { E2eeAccounts } from '../e2ee/e2ee-accounts.service.js';
import { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import {
  GROUP_CHAT_TOLD,
  type GroupChatNotice,
} from '../group-chats/group-chat.events.js';
import { GroupChat } from '../group-chats/group-chat.entity.js';
import {
  type GroupStanding,
  groupStandingSchema,
} from '../group-chats/group-chat-notice.js';
import {
  type ChatWire,
  detailsWireSchema,
  listWireSchema,
  type RemoteInvite,
} from '../group-chats/group-chat-wire.js';
import { RemoteGroupChat } from '../group-chats/remote-group-chat.entity.js';
import { BetweenServers, Unreachable } from './between-servers.js';
import { FederatedActors } from './federated-actors.service.js';
import { failureKind } from './federation-logging.js';
import { Budget } from './relay-budget.js';

/** Invitations from other servers that may wait for one person: more are dropped. */
const MAX_WAITING = 100;
/** How often a server is asked for all of someone's chats, at most. */
const ASK_EVERY_MS = 60_000;
/** All of someone's chats: MAX_WAITING invitations of them with the largest pictures (111 KB), and room for the rest. */
const LIST = { maxBytes: 16 * 1024 * 1024, timeoutMs: 20_000 };

/** The errors of that server that are this one's to hand on. */
const RELAYED: Record<string, I18nKey> = {
  GROUP_CHAT_UNAVAILABLE: 'errors.groupChat.unavailable',
  GROUP_CHAT_STALE: 'errors.groupChat.stale',
  FORBIDDEN: 'errors.http.forbidden',
  CHAT_KEY_INVALID: 'errors.messages.chatKeyInvalid',
  MESSAGE_NOT_FOUND: 'errors.messages.messageNotFound',
  ATTACHMENT_INVALID: 'errors.messages.attachmentInvalid',
  ATTACHMENT_NOT_FOUND: 'errors.messages.attachmentNotFound',
};

/** Whether that server answered that the chat is not theirs (any more). */
export const isUnavailable = (error: unknown): boolean =>
  error instanceof AppException && error.errorCode === 'GROUP_CHAT_UNAVAILABLE';

export interface AskOptions {
  body?: object;
  timeoutMs?: number;
  maxBytes?: number;
}

/** A chat as its server just said it stands for one person. */
interface Said {
  chatId: string;
  groupId: string;
  at: string;
  now: GroupStanding;
  /** Asked for when it is left out. */
  invite?: RemoteInvite | null;
}

/** What `take()` did. */
export interface Taken {
  changed: boolean;
  /** When an invitation is news: the row's `preferenceId`, for its push. */
  invited: string | null;
}
const NOTHING: Taken = { changed: false, invited: null };

/** Where the person stands, out of what that server says of a chat. */
export const standingOf = (chat: ChatWire): GroupStanding =>
  groupStandingSchema.parse(chat);

/**
 * Where people of this server stand in group chats of other Pletyvo
 * servers (RemoteGroupChat): kept from what those tell (in the inbox, and
 * in every answer), each word only from the chat's owner's server and only
 * when it is no older than what is known. And the asking itself: requests
 * of `/group-chats-api` there, signed by the person.
 */
@Injectable()
export class RemoteGroupChats {
  private readonly logger = new Logger('Federation');

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly between: BetweenServers,
    private readonly federated: FederatedActors,
    private readonly accounts: E2eeAccounts,
    private readonly blocks: FederationBlocks,
    private readonly clock: Clock,
    private readonly events: EventEmitter2,
  ) {}

  /** `Unreachable` when that server is silent; its own errors as this one's. */
  async ask<S extends z.ZodType>(
    viewer: Viewer,
    owner: Actor,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    schema: S | null,
    { body, timeoutMs, maxBytes }: AskOptions = {},
  ): Promise<z.infer<S>> {
    if (await this.blocks.isBlockedUrl(owner.uri)) throw new Unreachable();
    return this.between.call(
      viewer,
      owner,
      '/group-chats-api',
      method,
      path,
      schema,
      RELAYED,
      body,
      timeoutMs,
      maxBytes,
    );
  }

  /**
   * Keeps what the chat's server said of someone. A chat they have no row
   * of is taken only as an invitation, `anew`: any other word is of one
   * they left while that server was silent. An invitation needs what the
   * owner signed, which is asked for: `Unreachable` when it can't be had.
   */
  async take(
    owner: Actor,
    actorId: string,
    said: Said,
    { anew = false } = {},
  ): Promise<Taken> {
    const { chatId } = said;
    const row = await this.row(actorId, chatId);
    if (row ? row.ownerId !== owner.id : !anew) return NOTHING;
    if (!row && !(await this.mayInvite(owner, actorId, chatId))) return NOTHING;
    if (said.now.state === 'invited' && said.invite === undefined) {
      const full = await this.invitation(owner, actorId, chatId);
      if (!full) return this.drop(owner, actorId, chatId, said.at);
      said = full;
    }
    const { now, at, groupId, invite } = said;
    const saidAt = new Date(at);
    // Until a chat key has the name, only the invitation does: news that
    // don't speak of it don't take it.
    const keeps =
      invite === undefined && now.state === 'member' && !now.profile;
    if (!row) {
      if (now.state !== 'invited' || !invite) return NOTHING;
      const { raw } = await this.db
        .createQueryBuilder()
        .insert()
        .into(RemoteGroupChat)
        .values({
          actorId,
          chatId,
          ownerId: owner.id,
          groupId,
          standing: now,
          invite,
          saidAt,
          askedAt: new Date(this.clock.now()),
        })
        .orIgnore()
        .returning('preference_id')
        .execute();
      const [added] = raw as { preference_id: string }[];
      return added ? { changed: true, invited: added.preference_id } : NOTHING;
    }
    const preferenceId =
      now.muted === row.standing.muted ? row.preferenceId : newId();
    const { affected } = await this.db.getRepository(RemoteGroupChat).update(
      {
        actorId,
        chatId,
        ownerId: owner.id,
        saidAt: LessThanOrEqual(saidAt),
      },
      {
        groupId,
        standing: now,
        ...(keeps ? {} : { invite: invite ?? null }),
        saidAt,
        preferenceId,
      },
    );
    if (!affected) return NOTHING;
    const again =
      now.state === 'invited' &&
      row.standing.state === 'member' &&
      !(await this.blocked(actorId, owner));
    return {
      changed: !isDeepStrictEqual(now, row.standing),
      invited: again ? preferenceId : null,
    };
  }

  /** The chat's server says they are out of it. */
  async drop(
    owner: Actor,
    actorId: string,
    chatId: string,
    at: string,
  ): Promise<Taken> {
    const { affected } = await this.db.getRepository(RemoteGroupChat).delete({
      actorId,
      chatId,
      ownerId: owner.id,
      saidAt: LessThanOrEqual(new Date(at)),
    });
    return { changed: !!affected, invited: null };
  }

  /**
   * Asks each server for all of the person's chats there, when it wasn't
   * asked within a minute: for what it told while this one was out of
   * reach. Their open tabs hear of what changed. Never throws.
   */
  async refresh(actorId: string): Promise<void> {
    try {
      const now = this.clock.now();
      const [due] = await this.db.query<[{ owner_id: string }[], number]>(
        `UPDATE remote_group_chats SET asked_at = $2
          WHERE actor_id = $1 AND asked_at < $3 RETURNING owner_id`,
        [actorId, new Date(now), new Date(now - ASK_EVERY_MS)],
      );
      if (due.length === 0) return;
      const owners = await this.db
        .getRepository(Actor)
        .findBy({ id: In(due.map((row) => row.owner_id)) });
      // One owner of each server is asked for all of that server's.
      const servers = new Map(owners.map((owner) => [owner.domain, owner]));
      await Promise.all(
        [...servers.values()].map((owner) =>
          this.refreshFrom(owner, actorId).catch((error: unknown) => {
            this.logger.debug(
              `Asking another server for group chats failed: ${failureKind(error)}`,
            );
          }),
        ),
      );
    } catch (error) {
      this.logger.error(
        'Reading the group chats of other servers again failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * Whether all they have of the chat is an invitation by someone they
   * blocked: it is kept, but they never learn of it, nor of what changes.
   */
  async hides(owner: Actor, actorId: string, chatId: string): Promise<boolean> {
    const row = await this.row(actorId, chatId);
    return (
      row?.standing.state === 'invited' && (await this.blocked(actorId, owner))
    );
  }

  private blocked(actorId: string, owner: Actor): Promise<boolean> {
    return this.db.manager.existsBy(Block, {
      blockerActorId: actorId,
      blockedActorId: owner.id,
    });
  }

  tell(notice: GroupChatNotice): void {
    this.events.emit(GROUP_CHAT_TOLD, notice);
  }

  row(actorId: string, chatId: string): Promise<RemoteGroupChat | null> {
    return this.db
      .getRepository(RemoteGroupChat)
      .findOneBy({ actorId, chatId });
  }

  private async refreshFrom(owner: Actor, actorId: string): Promise<void> {
    const known = new Set(
      (
        await this.db.getRepository(RemoteGroupChat).find({
          select: { chatId: true },
          where: { actorId, owner: { domain: owner.domain! } },
        })
      ).map((row) => row.chatId),
    );
    const { at, items } = await this.ask(
      { id: null, actorId },
      owner,
      'GET',
      '/chats',
      listWireSchema,
      LIST,
    );
    const budget = new Budget();
    let changed: string | null = null;
    for (const chat of items) {
      const whose = await this.between.actorAt(chat.owner.url, budget);
      if (!whose || whose.domain !== owner.domain) continue;
      const hidden = await this.hides(whose, actorId, chat.id);
      const taken = await this.take(
        whose,
        actorId,
        {
          chatId: chat.id,
          groupId: chat.groupId,
          at,
          now: standingOf(chat),
          invite: chat.invite,
        },
        // One they had and have no more went while the answer was on its way.
        { anew: !known.has(chat.id) },
      );
      if (taken.changed && !hidden) changed = chat.id;
    }
    const [gone] = await this.db.query<
      [{ chat_id: string; hidden: boolean }[], number]
    >(
      `DELETE FROM remote_group_chats r USING actors o
        WHERE o.id = r.owner_id AND o.domain = $2 AND r.actor_id = $1
          AND r.said_at <= $3 AND r.chat_id <> ALL($4::uuid[])
        RETURNING r.chat_id, r.standing->>'state' = 'invited' AND EXISTS (
          SELECT 1 FROM blocks b WHERE b.blocker_actor_id = r.actor_id
            AND b.blocked_actor_id = r.owner_id) AS hidden`,
      [actorId, owner.domain, new Date(at), items.map((chat) => chat.id)],
    );
    const chatId = gone.find((row) => !row.hidden)?.chat_id ?? changed;
    if (chatId) this.tell({ chatId, actorIds: [actorId], what: 'changed' });
  }

  /** The invitation, as the owner signed it for them; null once there is none. */
  private async invitation(
    owner: Actor,
    actorId: string,
    chatId: string,
  ): Promise<Said | null> {
    try {
      const { at, chat } = await this.ask(
        { id: null, actorId },
        owner,
        'GET',
        `/chats/${chatId}`,
        detailsWireSchema,
      );
      return {
        chatId,
        groupId: chat.groupId,
        at,
        now: standingOf(chat),
        invite: chat.invite,
      };
    } catch (error) {
      if (isUnavailable(error)) return null;
      throw error;
    }
  }

  /**
   * Whether an invitation may reach them: they are someone the owner can
   * see, with messages on, who hasn't blocked the owner nor has too many
   * waiting; and the id is no group chat's of this server.
   */
  private async mayInvite(
    owner: Actor,
    actorId: string,
    chatId: string,
  ): Promise<boolean> {
    const { manager } = this.db;
    if (
      !(await this.federated.findById(actorId, { friends: [owner.id] })) ||
      !(await this.accounts.current(actorId)) ||
      (await this.blocked(actorId, owner)) ||
      (await manager.existsBy(GroupChat, { id: chatId }))
    )
      return false;
    const [{ waiting }] = await this.db.query<[{ waiting: number }]>(
      `SELECT count(*)::int AS waiting FROM remote_group_chats
        WHERE actor_id = $1 AND standing->>'state' = 'invited'`,
      [actorId],
    );
    return waiting < MAX_WAITING;
  }
}
