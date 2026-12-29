import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { OnOutboxMessage, Outbox } from '@nestjs/outbox';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { AppException } from '../common/app.exception.js';
import {
  E2EE_KEYS_REPLACED,
  E2eeAccounts,
  type KeysReplacedEvent,
} from '../e2ee/e2ee-accounts.service.js';
import { Unreachable } from '../federation/between-servers.js';
import {
  consumer,
  GROUP_CHAT_TOPICS,
  type KeysReplacedElsewhere,
  keysReplacedElsewhere,
  type LeftElsewhere,
  leftElsewhere,
} from '../federation/federation-outbox.js';
import {
  isUnavailable,
  RemoteGroupChats,
} from '../federation/remote-group-chats.js';
import type { GroupDepartureInput } from './group-chat.schemas.js';
import { RemoteGroupChat } from './remote-group-chat.entity.js';

/**
 * People here going out of group chats of other servers: by leaving, or by
 * starting over with new keys. Here it holds at once; a server that is
 * silent hears of it from the outbox, tried again for a while.
 */
@Injectable()
export class GroupDepartures {
  private readonly logger = new Logger('Federation');

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly outbox: Outbox<EntityManager>,
    private readonly remote: RemoteGroupChats,
    private readonly actors: ActorsService,
    private readonly accounts: E2eeAccounts,
  ) {}

  /**
   * They leave, or decline. Its refusals are thrown and change nothing
   * (`GROUP_CHAT_STALE`: signed for what has changed since).
   */
  async leave(
    {
      actorId,
      chatId,
      ownerId,
      owner,
      standing,
      invite,
    }: RemoteGroupChat & { owner: Actor },
    proof: GroupDepartureInput | null,
  ): Promise<void> {
    const declined =
      standing.state === 'invited' ? (invite?.invite.signature ?? null) : null;
    const left = { actorId, ownerId, chatId, proof, declined };
    let silent = false;
    try {
      await this.ask(owner, left);
    } catch (error) {
      if (!(error instanceof Unreachable)) throw error;
      silent = true;
    }
    await this.db.transaction(async (tx) => {
      await tx.delete(RemoteGroupChat, { actorId, chatId, ownerId });
      if (silent) await this.outbox.add(tx, leftElsewhere(left));
    });
    if (silent) this.outbox.notify();
  }

  @OnOutboxMessage(GROUP_CHAT_TOPICS.left, consumer('GroupDepartures'))
  async left(left: LeftElsewhere): Promise<void> {
    const owner = await this.actors.findById(left.ownerId);
    if (!owner) return;
    // Invited again since: what they said is of before, and would take them
    // out once more. The invitation they declined may be back as well, while
    // that server doesn't know: it still has to hear.
    const row = await this.remote.row(left.actorId, left.chatId);
    if (
      row &&
      (!left.declined || row.invite?.invite.signature !== left.declined)
    )
      return;
    await this.settled(() => this.ask(owner, left));
  }

  /** New keys take them out of every group: nothing there is for these. */
  @OnEvent(E2EE_KEYS_REPLACED)
  async keysReplaced({ actorId }: KeysReplacedEvent): Promise<void> {
    try {
      const chatIds = await this.db.transaction(async (tx) => {
        const [rows] = await tx.query<
          [{ chat_id: string; owner_id: string; domain: string }[], number]
        >(
          `DELETE FROM remote_group_chats r USING actors o
            WHERE r.actor_id = $1 AND o.id = r.owner_id
            RETURNING r.chat_id, r.owner_id, o.domain`,
          [actorId],
        );
        const owners = new Map(rows.map((row) => [row.domain, row.owner_id]));
        if (owners.size > 0)
          await this.outbox.add(
            tx,
            [...owners].map(([domain, ownerId]) =>
              keysReplacedElsewhere(domain, { actorId, ownerId }),
            ),
          );
        return rows.map((row) => row.chat_id);
      });
      if (chatIds.length === 0) return;
      this.outbox.notify();
      for (const chatId of chatIds)
        this.remote.tell({ chatId, actorIds: [actorId], what: 'changed' });
    } catch (error) {
      this.logger.error(
        'Taking a person with new keys out of group chats of other servers failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  @OnOutboxMessage(GROUP_CHAT_TOPICS.keysReplaced, consumer('GroupDepartures'))
  async newKeys({ actorId, ownerId }: KeysReplacedElsewhere): Promise<void> {
    const [actor, owner, record] = await Promise.all([
      this.actors.findById(actorId),
      this.actors.findById(ownerId),
      this.accounts.current(actorId),
    ]);
    if (!actor || !owner || !record) return;
    await this.settled(() =>
      this.remote.ask({ id: null, actorId }, owner, 'PUT', '/record', null, {
        body: this.accounts.recordView(record, actor.uri),
      }),
    );
  }

  private async ask(owner: Actor, left: LeftElsewhere): Promise<void> {
    try {
      await this.remote.ask(
        { id: null, actorId: left.actorId },
        owner,
        'POST',
        `/chats/${left.chatId}/departures`,
        null,
        { body: { proof: left.proof } },
      );
    } catch (error) {
      // Out of it already, by the owner's hand or a request that got there.
      if (!isUnavailable(error)) throw error;
    }
  }

  /** Any answer ends it: only silence is asked again. */
  private async settled(ask: () => Promise<unknown>): Promise<void> {
    try {
      await ask();
    } catch (error) {
      if (error instanceof AppException) return;
      throw new Error('Another server was not told of who left a group chat');
    }
  }
}
