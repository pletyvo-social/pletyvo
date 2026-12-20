import { readFileSync } from 'node:fs';
import type { NotificationView } from './notification.views.js';
import {
  actorName,
  actorPath,
  messageBodyKey,
  messagePush,
  pathOf,
  pushBodyKey,
} from './push-message.js';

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

  // Several people may each have picked another emoji; one taken back has none.
  it('names the emoji of a reaction only when one person gave it and it is still there', () => {
    const reaction = (actorCount: number, emoji: string | null) =>
      ({ type: 'reaction', comment, actorCount, emoji }) as NotificationView;
    expect(pushBodyKey(reaction(1, '😂'))).toBe('reaction');
    expect(pushBodyKey(reaction(3, '😂'))).toBe('reaction_plain');
    expect(pushBodyKey(reaction(1, null))).toBe('reaction_plain');
    expect(bodies('en').reaction_plain).toBe('reacted to your comment');
    expect(bodies('uk').reaction_plain).toBe('реакція на ваш коментар');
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

describe('the push for a message', () => {
  const lines = (locale: string): Record<string, string> =>
    JSON.parse(
      readFileSync(
        new URL(`../i18n/${locale}/notifications.json`, import.meta.url),
        'utf8',
      ),
    ).push;
  const conversationId = '0193e2a0-0000-7000-8000-000000000001';
  const sender = {
    id: 'a',
    type: 'person',
    username: 'olena',
    handle: '@olena@here.example',
    displayName: 'Олена К.',
  };

  it('has one fixed line for a message and one for a request, in each language', () => {
    expect(messageBodyKey(false)).toBe('message');
    expect(messageBodyKey(true)).toBe('chatRequest');
    expect(lines('en').message).toBe('New message');
    expect(lines('uk').message).toBe('Нове повідомлення');
    expect(lines('en').chatRequest).toBe('Wants to write to you');
    expect(lines('uk').chatRequest).toBe('Хоче вам написати');
  });

  it('names who wrote and leads to the conversation, and says nothing of what was written', () => {
    for (const locale of ['en', 'uk'])
      expect(
        messagePush({
          conversationId,
          sender: sender as never,
          body: lines(locale).message,
          unread: 4,
          bannedName: lines(locale).bannedName,
        }),
      ).toEqual({
        id: conversationId,
        type: 'message',
        title: 'Олена К.',
        body: lines(locale).message,
        url: `/messages/${conversationId}`,
        tag: `message:${conversationId}`,
        unread: 4,
      });
  });

  it('names someone without a display name by their handle, which says where they are', () => {
    const push = (from: object | undefined) =>
      messagePush({
        conversationId,
        sender: from as never,
        body: 'New message',
        unread: 0,
        bannedName: 'Banned User',
      }).title;

    expect(push({ ...sender, displayName: null })).toBe('@olena@here.example');
    expect(push({ ...sender, displayName: '  ' })).toBe('@olena@here.example');
    expect(push({ ...sender, displayName: null, handle: null })).toBe('olena');
    expect(push(undefined)).toBe('?');
  });

  it('names a banned sender as the app does, in the reader’s language, not by their own name', () => {
    expect(lines('en').bannedName).toBe('Banned User');
    expect(lines('uk').bannedName).toBe('Заблокований користувач');
    for (const locale of ['en', 'uk'])
      expect(
        messagePush({
          conversationId,
          sender: { ...sender, banned: true } as never,
          body: lines(locale).message,
          unread: 0,
          bannedName: lines(locale).bannedName,
        }).title,
      ).toBe(lines(locale).bannedName);
  });
});

describe('actorName', () => {
  const olena = { username: 'olena', handle: '@olena@here.example', displayName: 'Olena' };

  it('names a banned person by the label given, anyone else by their name', () => {
    expect(actorName({ ...olena, banned: true } as never, 'Banned User')).toBe('Banned User');
    expect(actorName({ ...olena, banned: false } as never, 'Banned User')).toBe('Olena');
  });
});
