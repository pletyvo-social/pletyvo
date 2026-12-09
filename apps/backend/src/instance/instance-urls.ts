import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ActorType } from '../actors/actor-type.js';
import type { Env } from '../config/env.js';
import { LOCAL_NAME_PATTERN } from './local-name.js';

/** The path segment of each actor type: `/users/{name}`, `/groups/{name}`. */
const ACTOR_SEGMENTS = {
  person: 'users',
  group: 'groups',
} as const satisfies Record<ActorType, string>;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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
    if (!UUID_PATTERN.test(id))
      throw new Error(`Not a lower-case UUID: ${JSON.stringify(id)}`);
    return `${this.base}/posts/${id}`;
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
  if (!LOCAL_NAME_PATTERN.test(name)) {
    throw new Error(`Not a valid local name: ${JSON.stringify(name)}`);
  }
  return name;
}
