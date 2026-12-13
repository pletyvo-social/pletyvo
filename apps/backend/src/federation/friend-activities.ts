import type { Logger } from '@nestjs/common';
import type { Context } from '@fedify/fedify';
import { type Activity, getTypeId, type Recipient } from '@fedify/vocab';
import type { Actor } from '../actors/actor.entity.js';
import { logFailure } from './federation-logging.js';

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
 * change it tells stands either way.
 */
export async function sendFriendActivity(
  ctx: Context<void>,
  identifier: string,
  remote: Pick<Actor, 'uri'>,
  recipient: Recipient,
  activity: Activity,
  logger: Logger,
): Promise<void> {
  const local = ctx.getActorUri(identifier).href;
  try {
    await ctx.sendActivity({ identifier }, recipient, activity, {
      preferSharedInbox: true,
      orderingKey: `friend:${[local, remote.uri].sort().join(' ')}`,
    });
  } catch (error) {
    // The type only: ids and addresses would name people on other servers.
    const type = getTypeId(activity).href.replace(/^.*[#/]/, '');
    logFailure(logger, `Sending a ${type} activity failed`, error);
  }
}
