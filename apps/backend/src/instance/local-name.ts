import { i18nIssueMessage } from '@nestjs/i18n';
import { z } from 'zod';

/**
 * Usernames and group slugs: one namespace, because WebFinger looks up
 * `acct:name@domain` without saying whether it wants a person or a group.
 */
export const LOCAL_NAME_PATTERN = /^[a-z0-9_]{3,30}$/;

/**
 * Names no one can take: top-level routes of the API, federation and the web
 * client, roles, and words that could pass for the server itself. Shorter
 * than 3 characters isn't listed: the pattern refuses it anyway.
 */
// prettier-ignore
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  // routes and endpoints
  'about', 'admin', 'api', 'app', 'assets', 'auth', 'explore', 'feed', 'group',
  'groups', 'health', 'help', 'home', 'inbox', 'login', 'logout', 'media',
  'messages', 'new', 'nodeinfo', 'notifications', 'outbox', 'post', 'posts',
  'profile', 'register', 'search', 'settings', 'signin', 'signout', 'signup',
  'static', 'status', 'user', 'users', 'webfinger', 'well_known', 'www',
  'followers', 'following', 'actor', 'actors', 'oauth', 'privacy', 'rules',
  'terms', 'edit', 'all', 'everyone',
  'mine', // GET /api/v1/groups/mine, beside /groups/:slug
  'topics', // GET /api/v1/groups/topics, beside /groups/:slug
  // roles and the server itself
  'administrator', 'root', 'system', 'mod', 'moderator', 'moderators',
  'staff', 'support', 'security', 'abuse', 'official', 'instance', 'server',
  'pletyvo',
  // mail-like
  'postmaster', 'hostmaster', 'webmaster', 'noreply', 'no_reply', 'mail',
  // values that read as "nothing"
  'null', 'undefined', 'anonymous', 'deleted',
]);

/** The shape alone, for code that builds addresses from a stored name. */
export const localNameFormatSchema = z
  .string()
  .regex(LOCAL_NAME_PATTERN, i18nIssueMessage('validation.localName.format'));

/** A name a new person or group may take: the shape, and not reserved. */
const availableLocalNameSchema = localNameFormatSchema.refine(
  (name) => !RESERVED_NAMES.has(name),
  i18nIssueMessage('validation.localName.reserved'),
);

export function isValidLocalName(name: string): boolean {
  return availableLocalNameSchema.safeParse(name).success;
}

/**
 * A new username or group slug from the client: trimmed and lower-cased,
 * then checked. Use in request schemas: `{ username: localNameSchema }`.
 */
export const localNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(availableLocalNameSchema);
