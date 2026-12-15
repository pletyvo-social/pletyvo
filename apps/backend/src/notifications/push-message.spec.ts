import { readFileSync } from 'node:fs';
import type { NotificationView } from './notification.views.js';
import { actorPath, pathOf, pushBodyKey } from './push-message.js';

const view = (
  type: NotificationView['type'],
  comment: NotificationView['comment'],
) => ({ type, comment }) as NotificationView;

const bodies = (locale: string): Record<string, string> =>
  JSON.parse(
    readFileSync(
      new URL(`../i18n/${locale}/notifications.json`, import.meta.url),
      'utf8',
    ),
  ).push.body;

describe('pushBodyKey', () => {
  const comment = { id: 'c', excerpt: 'x' };

  it('says a comment was liked when it was, and a post otherwise', () => {
    expect(pushBodyKey(view('like', comment))).toBe('like_comment');
    expect(pushBodyKey(view('like', null))).toBe('like');
    expect(pushBodyKey(view('repost', null))).toBe('repost');
  });

  it('has a line for it in each language, apart from the post’s', () => {
    for (const locale of ['en', 'uk']) {
      const lines = bodies(locale);
      expect(lines.like_comment).toBeTruthy();
      expect(lines.like_comment).not.toBe(lines.like);
    }
    expect(bodies('en').like_comment).toBe('liked your comment');
    expect(bodies('en').like).toBe('liked your post');
  });
});

describe('pathOf', () => {
  const domain = 'here.example';
  const actor = {
    id: 'a',
    type: 'person',
    username: 'olena',
    handle: '@olena@here.example',
  };

  it('opens the post itself for what is about a post, else the person or group', () => {
    const post = { id: 'p1', excerpt: '', wall: actor };
    expect(
      pathOf({ type: 'like', post, actors: [actor] } as never, 'me', domain),
    ).toBe('/p/p1');
    expect(
      pathOf(
        { type: 'friend_request', post: null, actors: [actor] } as never,
        'me',
        domain,
      ),
    ).toBe('/u/olena');
  });

  it('opens the friends page for a person on another server, who has no page here', () => {
    // `/u/bob` would open the page of a namesake here, or nobody's.
    const remote = {
      id: 'b',
      type: 'person',
      username: 'bob',
      handle: '@bob@there.example',
    };
    const nameless = { ...remote, username: null, handle: null };
    for (const [type, from] of [
      ['friend_request', remote],
      ['friend_accepted', remote],
      ['friend_request', nameless],
    ] as const) {
      expect(
        pathOf(
          { type, post: null, group: null, actors: [from] } as never,
          'me',
          domain,
        ),
      ).toBe('/friends');
    }
  });
});

describe('actorPath', () => {
  it('opens a persona’s own page, not a person’s', () => {
    expect(
      actorPath(
        { id: 'p', type: 'persona', username: 'p_abc123def456' } as never,
        'me',
      ),
    ).toBe('/persona/p_abc123def456');
  });
});
