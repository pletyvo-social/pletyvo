import type { InboxContext } from '@fedify/fedify';
import type { Activity } from '@fedify/vocab';

/**
 * An inbox listener that ignores activities whose actor is on a blocked
 * server, and hands on the rest to `handler`. The request's signer was
 * checked already (blockedSignersMiddleware); this catches an activity an
 * allowed server passed on from a blocked one.
 */
export function skipBlockedActors<T extends Activity>(
  isBlockedUrl: (url: URL | null) => Promise<boolean>,
  ignore: (activity: Activity, reason: string) => void,
  handler: (ctx: InboxContext<void>, activity: T) => Promise<void> | void,
): (ctx: InboxContext<void>, activity: T) => Promise<void> {
  return async (ctx, activity) => {
    if (await isBlockedUrl(activity.actorId))
      return ignore(activity, 'its actor is on a blocked server');
    await handler(ctx, activity);
  };
}
