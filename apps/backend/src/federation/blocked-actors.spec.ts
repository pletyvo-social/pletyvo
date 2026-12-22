import type { InboxContext } from '@fedify/fedify';
import { Follow } from '@fedify/vocab';
import { skipBlockedActors } from './blocked-actors.js';

describe('skipBlockedActors', () => {
  const ctx = {} as InboxContext<void>;
  const blockedHosts = new Set(['blocked.example']);
  const isBlockedUrl = (url: URL | null) =>
    Promise.resolve(url !== null && blockedHosts.has(url.host));

  it('ignores an activity whose actor is on a blocked server', async () => {
    const handler = vi.fn();
    const ignore = vi.fn();
    const follow = new Follow({
      actor: new URL('https://blocked.example/users/a'),
    });
    await skipBlockedActors(isBlockedUrl, ignore, handler)(ctx, follow);
    expect(handler).not.toHaveBeenCalled();
    expect(ignore).toHaveBeenCalledWith(
      follow,
      'its actor is on a blocked server',
    );
  });

  it('hands on an activity of anyone else', async () => {
    const handler = vi.fn();
    const ignore = vi.fn();
    for (const follow of [
      new Follow({ actor: new URL('https://allowed.example/users/a') }),
      new Follow({}),
    ]) {
      await skipBlockedActors(isBlockedUrl, ignore, handler)(ctx, follow);
      expect(handler).toHaveBeenLastCalledWith(ctx, follow);
    }
    expect(ignore).not.toHaveBeenCalled();
  });
});
