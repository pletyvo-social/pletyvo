import { Injectable, type Logger } from '@nestjs/common';
import type { OutboxHandlerContext } from '@nestjs/outbox';
import type { Context, SendActivityOptions } from '@fedify/fedify';
import type { Activity, Recipient } from '@fedify/vocab';
import { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { failureKind, logFailure } from './federation-logging.js';
import { FederationService } from './federation.service.js';

/**
 * One try of an outbox message's hand-off to Fedify (FederationHandOffs):
 * the Fedify context to build its activities with, the signal that aborts
 * when the relay stops waiting for it, and `send()`, the only way its
 * activities go to Fedify's queue: never to a recipient of a blocked server.
 */
export class HandOff {
  constructor(
    readonly ctx: Context<void>,
    readonly signal: AbortSignal,
    private readonly inTurn: (send: () => Promise<void>) => Promise<void>,
    private readonly keep: (recipients: Recipient[]) => Promise<Recipient[]>,
  ) {}

  /**
   * Hands `activity` to Fedify (`Context.sendActivity()`), in its key's turn
   * (FederationHandOffs). Nothing once the try is out of time: it throws
   * the signal's reason instead. Recipients on blocked servers are left
   * out; with none left, nothing is sent, and that is no failure.
   */
  async send(
    sender: { identifier: string },
    recipients: Recipient | Recipient[],
    activity: Activity,
    options?: SendActivityOptions,
  ): Promise<void> {
    const kept = await this.keep([recipients].flat());
    if (kept.length === 0) return;
    return this.inTurn(() =>
      this.ctx.sendActivity(sender, kept, activity, options),
    );
  }
}

/**
 * Runs the tries of outbox messages' hand-offs to Fedify (`run()`), so a
 * key's activities reach Fedify's queue in the order of its messages.
 *
 * The relay gives a try 10 s (src/database/outbox.module.ts). When it runs
 * out, the relay counts it as failed and the message waits for its next
 * try, but the try may still be running, and must not send anything after
 * what comes later. So every send checks the signal first, and none
 * starts once the try is out of time; a send already under way then is
 * waited for, in this process, before any other send of the same key
 * (the message's key, its id when it has none). A message tried again may
 * so hand over again what reached Fedify's queue already, with the same
 * ids, but always before what follows it in its key.
 *
 * Across instances one thing is left: a send under way in one instance
 * when its try ran out (held up there, say by Redis) may reach the queue
 * after what the message's next try, taken by another instance, and the
 * messages after it sent.
 */
@Injectable()
export class FederationHandOffs {
  /** Each key's send under way in this process, for the next to wait on. */
  private readonly sending = new Map<string, Promise<void>>();

  constructor(
    private readonly federation: FederationService,
    private readonly blocks: FederationBlocks,
  ) {}

  /**
   * Runs `work`, one try of the hand-off of the message `context` is of. A
   * failure is logged as logFailure() does, and thrown again, saying what
   * failed and its kind only (HandOffError): the outbox tries the message
   * again later, and logs and keeps (as a dead letter's history) the
   * message of what it catches, which must name nobody on another server.
   * A try that ran out of time throws quietly: the relay counted and
   * logged it already.
   */
  async run(
    context: OutboxHandlerContext,
    logger: Logger,
    what: string,
    work: (handOff: HandOff) => Promise<void>,
  ): Promise<void> {
    const { message, signal } = context;
    const key = message.key ?? message.id;
    const handOff = new HandOff(
      this.federation.context(),
      signal,
      (send) => this.inTurn(key, signal, send),
      (recipients) => this.unblocked(recipients),
    );
    try {
      signal.throwIfAborted();
      await work(handOff);
    } catch (error) {
      if (signal.aborted) throw error;
      logFailure(logger, what, error);
      throw new HandOffError(`${what}: ${failureKind(error)}`);
    }
  }

  /**
   * The recipients on no blocked server: neither they (their id) nor their
   * inbox or shared inbox. Each host is checked once.
   */
  private async unblocked(recipients: Recipient[]): Promise<Recipient[]> {
    const urls = (recipient: Recipient) =>
      [
        recipient.id,
        recipient.inboxId,
        recipient.endpoints?.sharedInbox,
      ].filter((url): url is URL => url != null);
    const hosts = new Set(recipients.flatMap(urls).map((url) => url.host));
    const blocked = new Set<string>();
    await Promise.all(
      [...hosts].map(async (host) => {
        if (await this.blocks.isBlocked(host)) blocked.add(host);
      }),
    );
    return recipients.filter(
      (recipient) => !urls(recipient).some((url) => blocked.has(url.host)),
    );
  }

  private async inTurn(
    key: string,
    signal: AbortSignal,
    send: () => Promise<void>,
  ): Promise<void> {
    for (
      let before = this.sending.get(key);
      before;
      before = this.sending.get(key)
    )
      await before.catch(() => undefined);
    signal.throwIfAborted();
    const sending = send();
    this.sending.set(key, sending);
    try {
      await sending;
    } finally {
      if (this.sending.get(key) === sending) this.sending.delete(key);
    }
  }
}

/** A hand-off to Fedify that failed, by what failed and its kind alone. */
export class HandOffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HandOffError';
  }
}
