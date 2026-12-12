import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Brackets, DataSource, In } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { likePattern } from '../common/like-pattern.js';
import { RemoteActorLookup } from '../federation/remote-actor-lookup.js';
import { Follow } from '../follows/follow.entity.js';
import { type Friendship, friendshipOf } from '../follows/follows.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import type { PostPage } from '../posts/post.views.js';
import { PostsService } from '../posts/posts.service.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { User } from '../users/user.entity.js';
import type { Address, SearchQuery } from './search.schemas.js';
import type { PersonPage, PersonResult } from './search.views.js';

const notFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'ACTOR_NOT_FOUND',
    'errors.search.notFound',
  );

/**
 * Finding people and posts for a signed-in user. Groups are found by
 * `GET /groups?query=`. Every local profile is open to signed-in people,
 * so nobody found here is hidden from them.
 */
@Injectable()
export class SearchService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly actors: ActorsService,
    private readonly lookup: RemoteActorLookup,
    private readonly postsService: PostsService,
    private readonly profiles: ProfilesService,
    private readonly urls: InstanceUrls,
    private readonly activity: ActivityLog,
  ) {}

  /**
   * People here, and those of other servers this one already knows, whose
   * username or display name has the text in it; newest accounts first.
   */
  async people(
    user: User,
    { q, cursor, limit }: SearchQuery,
  ): Promise<PersonPage> {
    const builder = this.db
      .getRepository(Actor)
      .createQueryBuilder('actor')
      .where("actor.type = 'person'")
      .andWhere(
        new Brackets((match) =>
          match
            .where('actor.username ILIKE :pattern')
            .orWhere('actor.displayName ILIKE :pattern'),
        ),
        // "@olena" finds olena: people type the @ of a handle.
        { pattern: likePattern(q.replace(/^@/, '')) },
      );
    if (cursor) builder.andWhere('actor.id < :cursor', { cursor });
    // One extra row says whether there is a next page.
    const rows = await builder
      .orderBy('actor.id', 'DESC')
      .limit(limit + 1)
      .getMany();
    const page = rows.slice(0, limit);
    return {
      items: await this.results(user, page),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }

  posts(user: User, { q, cursor, limit }: SearchQuery): Promise<PostPage> {
    return this.postsService.search(user, q, { cursor, limit });
  }

  /**
   * The person or group at `@name@host`. One here is read from the
   * database; one elsewhere is asked of its server and stored, so it can be
   * shown and followed. When that server is silent, what is already known
   * of them is used.
   */
  async address(user: User, { name, host }: Address): Promise<PersonResult> {
    if (host === this.urls.domain) {
      const actor = await this.actors.findLocal(name);
      if (!actor) throw notFound();
      return (await this.results(user, [actor]))[0];
    }
    const found = await this.lookup.lookup(name, host);
    if (found.status === 'found') {
      if (found.actor.domain === this.urls.domain) throw notFound();
      const actor = await this.actors.upsertRemote(found.actor);
      this.activity.record('federation.actor_looked_up', {
        userId: user.id,
        actorId: user.actorId,
        targetActorId: actor.id,
      });
      return (await this.results(user, [actor]))[0];
    }
    // Their server said no: they're gone, whatever was stored before.
    if (found.status === 'not_found') throw notFound();
    const known = await this.knownRemote(name, host);
    if (known) return (await this.results(user, [known]))[0];
    throw new AppException(
      HttpStatus.BAD_GATEWAY,
      'SERVER_UNREACHABLE',
      'errors.search.serverUnreachable',
    );
  }

  /** A remote actor already stored by its name and server. */
  private knownRemote(name: string, host: string): Promise<Actor | null> {
    return this.db
      .getRepository(Actor)
      .createQueryBuilder('actor')
      .where('lower(actor.username) = lower(:name)', { name })
      .andWhere('actor.domain = :host', { host })
      .getOne();
  }

  private async results(user: User, actors: Actor[]): Promise<PersonResult[]> {
    const ids = actors.map((actor) => actor.id);
    const [summaries, friendships] = await Promise.all([
      this.profiles.summaries(ids),
      this.friendships(user.actorId, ids),
    ]);
    return actors.flatMap((actor) => {
      const summary = summaries.get(actor.id);
      if (!summary) return [];
      return [
        {
          actor: summary,
          friendship: friendships.get(actor.id) ?? 'none',
          local: actor.domain === null,
          self: actor.id === user.actorId,
        },
      ];
    });
  }

  /** Where the viewer stands with each of `ids` (FRIENDSHIPS), in one query. */
  private async friendships(
    me: string,
    ids: string[],
  ): Promise<Map<string, Friendship>> {
    const others = ids.filter((id) => id !== me);
    if (others.length === 0) return new Map();
    const rows = await this.db.getRepository(Follow).find({
      select: { followerActorId: true, followedActorId: true, status: true },
      where: [
        { followerActorId: me, followedActorId: In(others) },
        { followerActorId: In(others), followedActorId: me },
      ],
    });
    return new Map(
      others.map((id) => [
        id,
        friendshipOf(
          rows.find((row) => row.followedActorId === id) ?? null,
          rows.find((row) => row.followerActorId === id) ?? null,
        ),
      ]),
    );
  }
}
