import type { ActorSummary } from '../profiles/profile.views.js';
import type { NotificationView } from './notification.views.js';

/**
 * What a pushed notification carries: who did what, and where it leads.
 * Never what anyone wrote, and no token: it passes through the push service
 * of the person's browser (Google's, Mozilla's, Apple's), encrypted.
 */
export interface PushMessage {
  id: string;
  type: NotificationView['type'];
  title: string;
  body: string;
  /** A path of the web app. */
  url: string;
  /** The same for a group's notifications: a newer one replaces the shown one. */
  tag: string;
  /** For the badge on the installed app's icon. */
  unread: number;
}

/** The name to show: the display name, else the username or handle. */
export function actorName(actor: ActorSummary): string {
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
  return view.type === 'like' && view.comment ? 'like_comment' : view.type;
}
