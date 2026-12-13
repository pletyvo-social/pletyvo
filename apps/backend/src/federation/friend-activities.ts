import { Injectable, type Logger } from '@nestjs/common';
import type { Context } from '@fedify/fedify';
import { type Activity, getTypeId, type Recipient } from '@fedify/vocab';
import type { Actor } from '../actors/actor.entity.js';
import { logFailure } from './federation-logging.js';
import { secureRecipients } from './secure-recipients.js';

/** Where to deliver to a remote actor, from its row. */
export function recipientOf(actor: Actor): Recipient {
  return {
    id: new URL(actor.uri),
    inboxId: new URL(actor.inboxUrl),
    endpoints: {
      sharedInbox: actor.sharedInboxUrl ? new URL(actor.sharedInboxUrl) : null,
    },
  };
}

/**
 * Sends `activity` from the local actor `identifier` to `remote`. Follow
 * traffic between the two goes out in order: one ordering key per pair,
 * whichever side's change it tells. A failure is logged, never thrown: the
 * change it tells stands either way. Not sent at all to an inbox that isn't
 * https unless `allowInsecure` (secureRecipients()).
 */
export async function sendFriendActivity(
  ctx: Context<void>,
  identifier: string,
  remote: Pick<Actor, 'uri'>,
  recipient: Recipient,
  activity: Activity,
  logger: Logger,
  allowInsecure: boolean,
): Promise<void> {
  const [to] = secureRecipients([recipient], allowInsecure, logger);
  if (!to) return;
  const local = ctx.getActorUri(identifier).href;
  try {
    await ctx.sendActivity({ identifier }, to, activity, {
      preferSharedInbox: true,
      orderingKey: `friend:${[local, remote.uri].sort().join(' ')}`,
    });
  } catch (error) {
    // The type only: ids and addresses would name people on other servers.
    const type = getTypeId(activity).href.replace(/^.*[#/]/, '');
    logFailure(logger, `Sending a ${type} activity failed`, error);
  }
}

/**
 * Friendship activities between a local person and a remote one go out one
 * pair at a time, in the order their changes were committed: what local
 * people do (FriendFederation) and the answers to what came from the other
 * server (RemoteFriendships) alike. Each sending starts once the pair's
 * earlier one is done, so an answer to a later change is never queued in
 * Fedify ahead of what tells an earlier one; Fedify then keeps that order
 * (sendFriendActivity()). In this process only.
 */
@Injectable()
export class FriendActivityChain {
  /** The last sending between each pair still running, for the next to wait on. */
  private readonly running = new Map<string, Promise<void>>();

  /**
   * Runs `send`, which tells the pair of actors `localId` and `remoteId` of
   * a change, after what the pair's earlier changes send. Called as soon as
   * the change is committed. `send` logs its own failures; one it throws
   * still lets the next one run.
   */
  run(
    localId: string,
    remoteId: string,
    send: () => Promise<void>,
  ): Promise<void> {
    const key = [localId, remoteId].sort().join(' ');
    const sending = (this.running.get(key) ?? Promise.resolve()).then(send);
    const done = sending.catch(() => undefined);
    this.running.set(key, done);
    void done.then(() => {
      if (this.running.get(key) === done) this.running.delete(key);
    });
    return sending;
  }
}
