import { Injectable, Logger } from '@nestjs/common';
import type { Actor } from '../actors/actor.entity.js';
import { AppException } from '../common/app.exception.js';
import type { Conversation } from '../conversations/conversation.entity.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { retentionSchema } from '../conversations/message-retention.js';
import {
  CATCH_UP_PAGE_MAX,
  type CatchUpPage,
  chosenRetentionSchema,
} from '../federation/e2ee-federation.schemas.js';
import { failureKind, logFailure } from '../federation/federation-logging.js';
import { RemoteE2ee } from '../federation/remote-e2ee.js';
import { RemoteMessages } from '../federation/remote-messages.js';
import { MessagePeople } from './message-people.js';

/** A conversation asks the other server for what it missed this often at most. */
const EVERY_MS = 60_000;
/** Pages read in one run; what is left waits for the next. */
const PAGES = 5;
/** Pages a run only moves past: nothing of them is stored, so more at once. */
const PAGES_MOVED_PAST = 20;

/**
 * What heals a conversation with a person on another server after a
 * delivery was lost: this server asks theirs for what they sent the
 * person here, from where it last got to, and stores what it does not
 * have, by the same rules as what is delivered
 * (`ConversationsService.receive()`). The cursor moves through these
 * pages only, never with a delivery: one may arrive while an earlier one
 * is still missing.
 *
 * After a block was taken back, or a declined request reopened, the next
 * run only moves the cursor to the end: what was sent meanwhile is never
 * to arrive.
 */
@Injectable()
export class CatchUp {
  private readonly logger = new Logger('Messages');

  constructor(
    private readonly conversations: ConversationsService,
    private readonly remote: RemoteE2ee,
    private readonly messages: RemoteMessages,
    private readonly people: MessagePeople,
  ) {}

  /**
   * One run for `local`, a person of this server, in their conversation
   * with `remote`: when it is the conversation's turn
   * (`ConversationsService.beginCatchUp()`), and other servers can tell
   * who asks. Never throws: a server that fails ends the run, which the
   * next one takes up where the cursor was last kept.
   */
  async run(
    conversation: Conversation,
    local: Actor,
    remote: Actor,
  ): Promise<void> {
    try {
      if (remote.domain === null) return;
      // Nothing is asked in the name of someone other servers can't see,
      // unless of a friend of theirs (`reaches()`).
      if (!(await this.people.reaches(local, remote))) return;
      const begun = await this.conversations.beginCatchUp(
        conversation.id,
        local.id,
        EVERY_MS,
      );
      if (begun) await this.read(conversation, local, remote, begun);
    } catch (error) {
      // Their server can't be reached: the kind of failure only.
      if (error instanceof AppException)
        this.logger.debug(`A catch-up stopped: ${failureKind(error)}`);
      else logFailure(this.logger, 'A catch-up failed', error);
    }
  }

  private async read(
    conversation: Conversation,
    local: Actor,
    remote: Actor,
    { cursor, discard }: { cursor: string | null; discard: boolean },
  ): Promise<void> {
    /** Chat keys this run asked their server for, there or not. */
    const asked = new Set<string>();
    for (let page = 0; page < (discard ? PAGES_MOVED_PAST : PAGES); page += 1) {
      const answer = await this.remote.sentTo(
        local,
        remote,
        cursor,
        CATCH_UP_PAGE_MAX,
      );
      // No conversation there for who asks, as far as that server says.
      if (!answer) return;
      // A request the person sent may be a chat by now: an Accept was lost.
      if (answer.accepted)
        await this.conversations.acceptedByOther(conversation.id, remote.id);
      // Told on every page: a change whose message is gone by now still counts.
      const told = chosenRetentionSchema.safeParse(answer.chatRetention);
      if (!discard && answer.chatRetention && told.success)
        await this.conversations.adoptRetention(conversation.id, told.data);
      if (!discard)
        await this.take(conversation, local, remote, answer.items, asked);
      const finished = answer.next === null;
      const reached = answer.next ?? answer.items.at(-1)?.cursor ?? cursor;
      const moved = await this.conversations.moveCatchUp(
        conversation.id,
        local.id,
        { from: cursor, to: reached, discard, finished },
      );
      if (!moved || finished) return;
      cursor = reached;
    }
  }

  /** Stores what a page lists, and fetches the chat keys that came with it. */
  private async take(
    conversation: Conversation,
    local: Actor,
    remote: Actor,
    items: CatchUpPage['items'],
    asked: Set<string>,
  ): Promise<void> {
    const origin = new URL(remote.uri).origin;
    const keyIds = new Set<string>();
    for (const item of items) {
      // A message's id is on its sender's server, as one delivered has it.
      if (new URL(item.uri).origin !== origin) continue;
      if (item.ciphertext === null) {
        await this.conversations.removeRemote(item.uri, remote.id);
        continue;
      }
      const result = await this.conversations.receive({
        recipient: local,
        sender: remote,
        uri: item.uri,
        clientId: item.clientId,
        keyId: item.keyId,
        ciphertext: Buffer.from(item.ciphertext, 'base64url'),
        attachments: item.attachments,
        // One it can't read is skipped: the app shows the line as unreadable.
        retentionMinutes: retentionSchema
          .optional()
          .catch(undefined)
          .parse(item.retention),
      });
      if (result.outcome === 'stored') keyIds.add(item.keyId);
    }
    for (const keyId of keyIds) {
      if (asked.has(keyId) || (await this.conversations.key(keyId))) continue;
      asked.add(keyId);
      await this.messages.fetchKey(conversation, local, remote, keyId);
    }
  }
}
