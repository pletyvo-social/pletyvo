import type { ActorSummary } from '../profiles/profile.views.js';
import type { NotificationView } from './notification.views.js';

/**
 * What a pushed notification carries: who did what, and where it leads.
 * Never what anyone wrote, and no token: it passes through the push service
 * of the person's browser (Google's, Mozilla's, Apple's), encrypted.
 */
export interface PushMessage {
  /** The notification's id; for a `message`, its conversation's. */
  id: string;
  /** A notification's type, or `message`: a new encrypted message or chat request. */
  type: NotificationView['type'] | 'message';
  title: string;
  body: string;
  /** A path of the web app. */
  url: string;
  /** The same for a group's notifications: a newer one replaces the shown one. */
  tag: string;
  /** For the badge on the installed app's icon. */
  unread: number;
}

/**
 * The name to show: the display name, else the username or handle; for a
 * banned person, `bannedName` (the app's "Banned User", in the reader's
 * language), as the app shows them.
 */
export function actorName(actor: ActorSummary, bannedName: string): string {
  if (actor.banned) return bannedName;
  return actor.displayName?.trim() || actor.username || actor.handle || '?';
}

/** The web app's page of an actor: a group's, a persona's, the person's own (`/me`), or another's. */
export function actorPath(actor: ActorSummary, ownActorId: string): string {
  if (actor.type === 'group') return `/g/${actor.username}`;
  if (actor.type === 'persona') return `/persona/${actor.username}`;
  return actor.id === ownActorId ? '/me' : `/u/${actor.username}`;
}

/**
 * Where a notification leads, as the web app's line leads: the post, the
 * group, or the person. A person on another server (`domain` is this
 * server's) has no page in the app, and `/u/{their name}` would open a
 * namesake's here: their line (a friend request, or one accepted) leads to
 * the friends page, where those are.
 */
export function pathOf(
  view: NotificationView,
  ownActorId: string,
  domain: string,
): string {
  if (view.type === 'post_failed') return '/notifications';
  if (view.post) return `/p/${view.post.id}`;
  if (view.group) return actorPath(view.group, ownActorId);
  const [first] = view.actors;
  if (!first) return '/notifications';
  return first.handle?.split('@').at(-1) === domain
    ? actorPath(first, ownActorId)
    : '/friends';
}

/**
 * The key, under `notifications.push.body`, of what the push says: a like of
 * a comment says so, as the post it is on isn't what was liked.
 */
export function pushBodyKey(view: NotificationView): string {
  if (view.type === 'like' && view.comment) return 'like_comment';
  // Of several people, each may have picked another emoji; none, once taken back.
  if (view.type === 'reaction' && (view.actorCount > 1 || !view.emoji))
    return 'reaction_plain';
  return view.type;
}

/**
 * The key, under `notifications.push`, of the one line a message's push
 * says: that there is one, or that someone asks to write (a chat request).
 */
export function messageBodyKey(request: boolean): 'chatRequest' | 'message' {
  return request ? 'chatRequest' : 'message';
}

/**
 * The push for a new encrypted message: who wrote (their display name, else
 * their handle, which also says from which server; `bannedName` for a
 * banned person), the fixed line `body`, and the conversation to open. Nothing of the message, which the server
 * can't read anyway, and no id of it. One conversation's pushes share a
 * tag: a newer one replaces the one shown.
 */
export function messagePush({
  conversationId,
  group = false,
  sender,
  body,
  unread,
  bannedName,
}: {
  conversationId: string;
  /** A group chat, whose name the server can't read. */
  group?: boolean;
  sender: ActorSummary | undefined;
  body: string;
  unread: number;
  bannedName: string;
}): PushMessage {
  return {
    id: conversationId,
    type: 'message',
    title: sender?.banned
      ? bannedName
      : sender?.displayName?.trim() ||
        sender?.handle ||
        sender?.username ||
        '?',
    body,
    url: `/messages/${conversationId}${group ? '?list=groups' : ''}`,
    tag: `message:${conversationId}`,
    unread,
  };
}
