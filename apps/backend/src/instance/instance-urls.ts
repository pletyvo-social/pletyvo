import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ActorType } from '../actors/actor-type.js';
import type { Env } from '../config/env.schema.js';
import { LOCAL_NAME_PATTERN } from './local-name.js';
import { z } from 'zod';

/** The path segment of each actor type: `/users/{name}`, `/groups/{name}`, `/personas/{name}`. */
export const ACTOR_SEGMENTS = {
  person: 'users',
  group: 'groups',
  persona: 'personas',
} as const satisfies Record<ActorType, string>;

/**
 * Ids as `newId()` makes them, of posts and of Follow activities; lower
 * case, so each has one address.
 */
const idSchema = z
  .uuid('Not a lower-case UUID')
  .refine((id) => id === id.toLowerCase(), 'Not a lower-case UUID');

/** `name`, `@name`, `name@domain` or `@name@domain`, lower-cased. */
const handleSchema = z
  .string()
  .regex(/^@?[^@\s]+(@[^@\s]+)?$/)
  .transform((handle) => {
    const [name, domain] = handle.toLowerCase().replace(/^@/, '').split('@');
    return { name, domain: domain as string | undefined };
  });

/** Programmer errors, not client ones: names reach here already validated. */
const nameSchema = z
  .string()
  .regex(LOCAL_NAME_PATTERN, 'Not a valid local name');

/**
 * Builds every canonical address of this server (docs/urls.md). Other servers
 * store these as ActivityPub ids, so they never change: build them here and
 * nowhere else.
 *
 * Names must already be valid local names (lower-case, see `local-name.ts`):
 * anything else is a bug, and throws rather than producing an address.
 */
@Injectable()
export class InstanceUrls {
  /** `example.org` or `localhost:3000`: the part after `@` in handles. */
  readonly domain: string;
  /** `https://example.org`, no trailing slash. */
  readonly base: string;

  constructor(config: ConfigService<Env, true>) {
    this.domain = config.get('INSTANCE_DOMAIN', { infer: true });
    this.base = config.get('INSTANCE_URL', { infer: true });
  }

  /** The actor's ActivityPub id: `{base}/users/{name}`, `{base}/groups/{name}`. */
  actor(type: ActorType, name: string): string {
    return `${this.base}/${ACTOR_SEGMENTS[type]}/${checkName(name)}`;
  }

  inbox(type: ActorType, name: string): string {
    return `${this.actor(type, name)}/inbox`;
  }

  outbox(type: ActorType, name: string): string {
    return `${this.actor(type, name)}/outbox`;
  }

  followers(type: ActorType, name: string): string {
    return `${this.actor(type, name)}/followers`;
  }

  following(type: ActorType, name: string): string {
    return `${this.actor(type, name)}/following`;
  }

  /** One inbox for the whole server, so a remote server delivers each activity once. */
  sharedInbox(): string {
    return `${this.base}/inbox`;
  }

  /** `{base}/posts/{id}`, whoever wrote the post and on whatever wall. */
  post(id: string): string {
    return `${this.base}/posts/${idSchema.parse(id)}`;
  }

  /**
   * The id of a Follow activity the person `name` sends to another server:
   * `{actor}#follows/{followId}`. Other servers name it in their answer.
   */
  followActivity(name: string, followId: string): string {
    return `${this.actor('person', name)}#follows/${idSchema.parse(followId)}`;
  }

  /**
   * The id of a Like activity the person `name` sends to another server:
   * `{actor}#likes/{likeId}`. Its Undo names it when the like is taken back.
   */
  likeActivity(name: string, likeId: string): string {
    return `${this.actor('person', name)}#likes/${idSchema.parse(likeId)}`;
  }

  /** The id of a local person's EmojiReact of a comment on another server, as `likeActivity()`'s. */
  reactionActivity(name: string, reactionId: string): string {
    return `${this.actor('person', name)}#reactions/${idSchema.parse(reactionId)}`;
  }

  /**
   * A message's permanent id between servers: `{base}/e2ee/messages/{id}`.
   * Encrypted messages go between Pletyvo servers only (docs/urls.md).
   */
  message(id: string): string {
    return `${this.base}/e2ee/messages/${idSchema.parse(id)}`;
  }

  /**
   * A reaction to a message, its id between servers:
   * `{base}/e2ee/reactions/{id}`. The `EmojiReact` that carries it has
   * this id; an `Undo` names it.
   */
  messageReaction(id: string): string {
    return `${this.base}/e2ee/reactions/${idSchema.parse(id)}`;
  }

  /**
   * The id of the `Accept` that tells another server a chat request of
   * its person was accepted: `{base}/e2ee/conversations/{id}#accept`.
   */
  conversationAccept(conversationId: string): string {
    return `${this.base}/e2ee/conversations/${idSchema.parse(conversationId)}#accept`;
  }

  /** Where another server reads the person's public key record. */
  e2eeKeys(name: string): string {
    return `${this.base}/e2ee/keys/${checkName(name)}`;
  }

  /** Where another server reads a chat key envelope, by its key id. */
  e2eeChatKey(keyId: string): string {
    return `${this.base}/e2ee/chat-keys/${idSchema.parse(keyId)}`;
  }

  /** Where another server asks for the messages the person sent its own. */
  e2eeOutbox(name: string): string {
    return `${this.base}/e2ee/outbox/${checkName(name)}`;
  }

  /** Where another server fetches an encrypted file of a message. */
  e2eeFile(attachmentId: string): string {
    return `${this.base}/e2ee/files/${idSchema.parse(attachmentId)}`;
  }

  /**
   * Where the app itself serves a stored file: `{base}/media/{key}`, the
   * key as `variantKey()` makes it. Not canonical (docs/urls.md): with
   * MEDIA_PUBLIC_URL, links point there.
   */
  media(key: string): string {
    return `${this.base}/media/${key}`;
  }

  /**
   * The local name in a handle as people type it: `olena`, `@olena` or
   * `@olena@{domain}` (any case). A handle on another server is `null`.
   */
  localName(handle: string): string | null {
    const parsed = handleSchema.safeParse(handle);
    if (!parsed.success) return null;
    const { name, domain } = parsed.data;
    return domain === undefined || domain === this.domain ? name : null;
  }

  /** `@name@domain`, as people write it. */
  handle(name: string): string {
    return `@${checkName(name)}@${this.domain}`;
  }

  /** `acct:name@domain`, the WebFinger resource. */
  acct(name: string): string {
    return `acct:${checkName(name)}@${this.domain}`;
  }

  webFinger(): string {
    return `${this.base}/.well-known/webfinger`;
  }

  nodeInfoDiscovery(): string {
    return `${this.base}/.well-known/nodeinfo`;
  }

  nodeInfo(): string {
    return `${this.base}/nodeinfo/2.1`;
  }
}

function checkName(name: string): string {
  return nameSchema.parse(name);
}
