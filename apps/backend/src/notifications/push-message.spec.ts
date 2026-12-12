import { readFileSync } from 'node:fs';
import type { NotificationView } from './notification.views.js';
import { pushBodyKey } from './push-message.js';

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
