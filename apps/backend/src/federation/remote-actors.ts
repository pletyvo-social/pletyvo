import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import type { Viewer } from '../common/viewer.js';
import { RemoteActorLookup } from './remote-actor-lookup.js';

const notFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'ACTOR_NOT_FOUND',
    'errors.search.notFound',
  );

/** Another server didn't answer, or not in a way this one can go by. */
export const serverUnreachable = () =>
  new AppException(
    HttpStatus.BAD_GATEWAY,
    'SERVER_UNREACHABLE',
    'errors.search.serverUnreachable',
  );

/** The server of the address is blocked here (FederationBlocks). */
export const serverBlocked = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    'FEDERATION_DOMAIN_BLOCKED',
    'errors.federation.domainBlocked',
  );

/** For the 403 errors of every route that finds someone by address. */
export const SERVER_BLOCKED = {
  FEDERATION_DOMAIN_BLOCKED:
    "The address is on a server this server's administrators blocked.",
};

/**
 * People and groups on other servers, by address (`@name@host`), for what a
 * signed-in user does with them: find them, ask them to be friends.
 */
@Injectable()
export class RemoteActors {
  constructor(
    @InjectRepository(Actor) private readonly rows: Repository<Actor>,
    private readonly actors: ActorsService,
    private readonly lookup: RemoteActorLookup,
    private readonly urls: InstanceUrls,
    private readonly activity: ActivityLog,
    private readonly blocks: FederationBlocks,
  ) {}

  /**
   * The actor at `@name@host`, asked of its server and stored, so it can be
   * shown and followed; the lookup is logged as the user's. When that
   * server is silent, what is already known of them is used. Nobody there
   * (or someone of this server's) is a 404, a silent server with nobody
   * known a 502. On a blocked server, a 403, and nothing is asked or used:
   * the address's server, or the one the actor lives on (its uri), when
   * that is another.
   */
  async resolve(user: Viewer, name: string, host: string): Promise<Actor> {
    if (await this.blocks.isBlocked(host)) throw serverBlocked();
    const found = await this.lookup.lookup(name, host);
    if (found.status === 'found') {
      if (found.actor.domain === this.urls.domain) throw notFound();
      if (await this.blocks.isBlockedUrl(found.actor.uri))
        throw serverBlocked();
      const actor = await this.actors.upsertRemote(found.actor);
      this.activity.record('federation.actor_looked_up', {
        userId: user.id ?? undefined,
        actorId: user.actorId,
        targetActorId: actor.id,
      });
      return actor;
    }
    // Their server said no: they're gone, whatever was stored before.
    if (found.status === 'not_found') throw notFound();
    const known = await this.known(name, host);
    if (known && (await this.blocks.isBlockedUrl(known.uri)))
      throw serverBlocked();
    if (known) return known;
    throw serverUnreachable();
  }

  /**
   * The actor at `@name@host` for someone signed in here (`viewer`): the
   * one known here, else `resolve()`d, with the same 403, 404 and 502. On
   * a blocked server, a 403 for one known here too, and nothing is asked.
   * One known here of another `type` than the one asked for (when given)
   * may be of who had the name there before: looked up as one not known
   * here, and, when the address names someone else now, the name is
   * theirs here too (`handOver()`). One not known here is looked up only
   * when `worthAsking()` says so (asked after the block is checked): a 404
   * otherwise.
   */
  async find(
    viewer: Viewer,
    name: string,
    host: string,
    {
      type,
      worthAsking,
    }: {
      type?: 'group' | 'person';
      worthAsking?: () => Promise<boolean>;
    } = {},
  ): Promise<Actor> {
    if (await this.blocks.isBlocked(host)) throw serverBlocked();
    const known = await this.known(name, host);
    if (known && (await this.blocks.isBlockedUrl(known.uri)))
      throw serverBlocked();
    if (known && (!type || known.type === type)) return known;
    if (worthAsking && !(await worthAsking())) throw notFound();
    const actor = await this.resolve(viewer, name, host);
    if (known && actor.id !== known.id) return this.handOver(known, actor);
    return actor;
  }

  /**
   * Gives `actor`, whom the address of `previous` names now (WebFinger),
   * that address's name: `previous` keeps theirs no longer, so `known()`
   * finds `actor` from then on. `actor` as it is then.
   */
  private async handOver(previous: Actor, actor: Actor): Promise<Actor> {
    if (actor.username !== null || previous.domain !== actor.domain)
      return actor;
    await this.rows.manager.transaction(async (manager) => {
      await manager.update(Actor, { id: previous.id }, { username: null });
      await manager.update(
        Actor,
        { id: actor.id, username: IsNull() },
        { username: previous.username },
      );
    });
    return (await this.rows.findOneBy({ id: actor.id })) ?? actor;
  }

  /** A remote actor already stored, by its name (any case) and server. */
  known(name: string, host: string): Promise<Actor | null> {
    return this.rows
      .createQueryBuilder('actor')
      .where('lower(actor.username) = lower(:name)', { name })
      .andWhere('actor.domain = :host', { host })
      .getOne();
  }
}
