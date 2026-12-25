import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { I18nService } from '@nestjs/i18n';
import { InjectRepository } from '@nestjs/typeorm';
import { type Context, FetchError, type RequestContext } from '@fedify/fedify';
import {
  type Activity,
  type Actor as ApActor,
  Announce,
  Create,
  Delete,
  Document,
  isActor,
  Note,
  Object as ApObject,
  PUBLIC_COLLECTION,
  Tombstone,
  Update,
} from '@fedify/vocab';
import {
  In,
  IsNull,
  type ObjectLiteral,
  Repository,
  type SelectQueryBuilder,
} from 'typeorm';
import { z } from 'zod';
import { Actor } from '../actors/actor.entity.js';
import type { Env } from '../config/env.schema.js';
import {
  sentStickerOf,
  StickersService,
} from '../stickers/stickers.service.js';
import { STORED_TYPE, STORED_VIDEO_TYPE } from '../media/media-options.js';
import { MediaService } from '../media/media.service.js';
import { PostMedia } from '../posts/post-media.entity.js';
import type { PostVisibility } from '../posts/post-options.js';
import {
  friendIdsSql,
  hiddenElsewhereSql,
  whereVisible,
} from '../posts/post-visibility.js';
import { Post } from '../posts/post.entity.js';
import { escapeHtml } from '../posts/render-post.js';
import { actorIdentifier } from './actor-identifier.js';
import {
  type FederatedActor,
  FederatedActors,
} from './federated-actors.service.js';
import { logFailure } from './federation-logging.js';
import { OUTBOX_PAGE_SIZE } from './federation-names.js';
import { answerPrivately } from './federation.service.js';
import { toInstant } from './temporal.js';

/** A post id in one of our addresses, as other servers send it back. */
export const postIdSchema = z.uuid();

/** A followers collection another server names for one of its people. */
const followersUrlSchema = z.url({ protocol: /^https?$/ });

// profile_visibility as ProfilePolicy.view reads it for no viewer; a group,
// and a persona (deleted too: what it wrote and kept stays), are open as any
// group is. The actors the columns `openAnyway` lists name count as open
// whatever theirs says.
const openProfile = (column: string, as: string, openAnyway?: string) => {
  const open = `(EXISTS (SELECT 1 FROM "profile_settings" "${as}"
      WHERE "${as}"."actor_id" = ${column} AND "${as}"."profile_visibility" = 'everyone')
    OR EXISTS (SELECT 1 FROM "groups" "${as}_g" WHERE "${as}_g"."actor_id" = ${column})
    OR EXISTS (SELECT 1 FROM "personas" "${as}_p" WHERE "${as}_p"."actor_id" = ${column}))`;
  return openAnyway ? `(${column} IN ${openAnyway} OR ${open})` : open;
};

/**
 * A post's author and wall other servers may see, its columns as `columns`
 * name them: an author whose profile is open to everyone, on their own
 * wall, a group's, or the wall of another person whose profile is open to
 * everyone. `openAnyway` as `openProfile()` takes it.
 */
const openAuthorAndWall = (
  columns: { author: string; wall: string },
  as: string,
  openAnyway?: string,
) =>
  `${openProfile(columns.author, `${as}_author`, openAnyway)}
    AND (${columns.wall} = ${columns.author}
      OR EXISTS (SELECT 1 FROM "groups" "${as}_group" WHERE "${as}_group"."actor_id" = ${columns.wall})
      OR ${openProfile(columns.wall, `${as}_wall`, openAnyway)})`;

/**
 * Limits a query on posts (`alias`) to those other servers may see, deleted
 * ones included.
 *
 * A post: `public` ones (never `wall_only`), written by a person whose
 * profile is open to everyone, on their own wall, a group's, or the wall of
 * another person whose profile is open to everyone. That is what an
 * anonymous visitor of the web app sees (`whereVisible`, `WallsService`),
 * less what stays on the wall, and less posts whose author other servers
 * can't look up. With `friends`, also the `followers` ones such a person
 * wrote on their own wall, which their friends read: those go to their
 * friends on other servers alone (FederationDelivery), and are served to
 * them alone (`FederatedPosts.object()`). So do, with `friends`, the
 * `public` and `followers` posts a person who shows their profile to
 * signed-in people only wrote on their own wall: their friends on other
 * servers count as signed in, and read them as posts for friends
 * (`visibilityElsewhere()`). Without it (outboxes, counts, quotes), public
 * ones only.
 *
 * A comment: one written by a person whose profile is open to everyone,
 * on a post here other servers may see (with `friends`, one for friends
 * too), or on a live post from another server. That server has the post
 * and decides who reads it; a comment on one that isn't public goes to its
 * author alone, for the post's readers (`notes()`). With `friends`, also
 * one by a person who shows their profile to signed-in people only, under
 * the post for friends of someone who does too, or under a post of a
 * friend of theirs on another server. Posts from other servers themselves
 * never are: their authors have no profile here.
 *
 * With `withHiddenAuthor`, the post's (or comment's) own author and the
 * owner of its wall count as open to everyone wherever the rules above name
 * them (as its author, as the author of the post a comment is under, as a
 * wall's owner), and so does the author of the post a comment is under: for
 * its deletion, which goes out though any of them hid their profile since,
 * so that what other servers had goes there too (FederationDelivery).
 * Anyone else it names still has to be open to everyone.
 */
export function whereFederable<T extends ObjectLiteral>(
  query: SelectQueryBuilder<T>,
  alias: string,
  {
    friends = false,
    withHiddenAuthor = false,
    groupMembers = false,
  }: {
    friends?: boolean;
    withHiddenAuthor?: boolean;
    /** Posts for a group's members too, on its wall: for the servers of its members alone. */
    groupMembers?: boolean;
  } = {},
): SelectQueryBuilder<T> {
  const openAnyway = withHiddenAuthor
    ? `(${alias}.authorActorId, ${alias}.wallActorId)`
    : undefined;
  // A post's own rules, its columns as `columns` name them.
  const federablePost = (
    columns: { visibility: string; author: string; wall: string },
    as: string,
    openToo = openAnyway,
  ) => {
    const open = `(${columns.visibility} = 'public'
      AND ${openAuthorAndWall(columns, as, openToo)})`;
    if (!friends) return open;
    return `(${open}
      OR (${columns.visibility} = 'followers'
        AND ${columns.wall} = ${columns.author}
        AND ${openProfile(columns.author, `${as}_friends`, openToo)})
      OR (${columns.visibility} IN ('public', 'followers')
        AND ${columns.wall} = ${columns.author}
        AND ${hiddenElsewhereSql(columns.author, `${as}_hidden`)}))`;
  };
  const parent = '"federable_parent"';
  const parentOpenAnyway = withHiddenAuthor
    ? `(${alias}.authorActorId, ${alias}.wallActorId, ${parent}."author_actor_id")`
    : undefined;
  const own = {
    visibility: `${alias}.visibility`,
    author: `${alias}.authorActorId`,
    wall: `${alias}.wallActorId`,
  };
  // Only posts proper: what is said under one for members isn't sent.
  const forMembers = groupMembers
    ? `OR (${alias}.visibility = 'followers'
        AND EXISTS (SELECT 1 FROM "groups" "federable_members_group"
          WHERE "federable_members_group"."actor_id" = ${alias}.wallActorId)
        AND ${openAuthorAndWall(own, 'federable_members', openAnyway)})`
    : '';
  const commenterOpen = openProfile(
    `${alias}.authorActorId`,
    'federable_commenter',
    openAnyway,
  );
  const parentFederable = federablePost(
    {
      visibility: `${parent}."visibility"`,
      author: `${parent}."author_actor_id"`,
      wall: `${parent}."wall_actor_id"`,
    },
    'federable_parent',
    parentOpenAnyway,
  );
  const parentRemote = `(${parent}."deleted_at" IS NULL
    AND EXISTS (SELECT 1 FROM "actors" "federable_parent_remote"
      WHERE "federable_parent_remote"."id" = ${parent}."author_actor_id"
        AND "federable_parent_remote"."domain" IS NOT NULL))`;
  // With `friends`, a commenter who hid their profile too: under a post for
  // the friends of a person who hid theirs (whose friends read all that is
  // said under it), and under a post of a friend of theirs on another
  // server (who counts as signed in, and whose server shows it to the
  // post's readers).
  const underParent = friends
    ? `((${parentFederable}
          AND (${commenterOpen}
            OR (${parent}."visibility" IN ('public', 'followers')
              AND ${parent}."wall_actor_id" = ${parent}."author_actor_id"
              AND ${hiddenElsewhereSql(`${parent}."author_actor_id"`, 'federable_parent_hidden')})))
        OR (${parentRemote}
          AND (${commenterOpen}
            OR ${friendsSql(`${alias}.authorActorId`, `${parent}."author_actor_id"`, 'federable_commenter_friend')})))`
    : `(${commenterOpen} AND (${parentFederable} OR ${parentRemote}))`;
  return query.andWhere(
    `((${alias}.replyToPostId IS NULL
        AND (${federablePost(own, 'federable')} ${forMembers}))
      OR (${alias}.replyToPostId IS NOT NULL
        AND EXISTS (SELECT 1 FROM "posts" ${parent}
          WHERE ${parent}."id" = ${alias}.replyToPostId
            AND ${underParent})))`,
  );
}

/**
 * SQL that is true when the actors the columns `a` and `b` name are friends:
 * each follows the other, both follows accepted (`friendIdsSql()`).
 */
const friendsSql = (a: string, b: string, as: string) =>
  `EXISTS (SELECT 1 FROM "follows" "${as}_mine"
    JOIN "follows" "${as}_theirs"
      ON "${as}_theirs"."follower_actor_id" = "${as}_mine"."followed_actor_id"
     AND "${as}_theirs"."followed_actor_id" = "${as}_mine"."follower_actor_id"
     AND "${as}_theirs"."status" = 'accepted'
    WHERE "${as}_mine"."follower_actor_id" = ${a}
      AND "${as}_mine"."followed_actor_id" = ${b}
      AND "${as}_mine"."status" = 'accepted')`;

/**
 * Whom a post (or the post a comment is under) is for where other servers
 * have it: as here, but a `public` one that a person who shows their
 * profile to signed-in people only (`authorHidden`) wrote on their own wall
 * is for their friends there alone, as one for friends: those friends
 * count as signed in, and nobody else there does (`whereFederable`).
 */
export function visibilityElsewhere(
  post: Pick<Post, 'visibility' | 'authorActorId' | 'wallActorId'>,
  authorHidden: boolean,
): PostVisibility {
  return post.visibility === 'public' &&
    authorHidden &&
    post.wallActorId === post.authorActorId
    ? 'followers'
    : post.visibility;
}

/**
 * Limits a query on posts (`alias`) to those whose people other servers
 * may see (`openAuthorAndWall()`, as `whereFederable` asks of a post), so
 * what other servers send about a post never reaches one hidden from them;
 * for `readerActorId`, a person on another server, also those on their own
 * wall of a person here who shows their profile to signed-in people only,
 * when the reader is their friend (who counts as signed in). A post stored
 * from another server passes: its own server decides.
 */
export function whereOpenToOtherServers<T extends ObjectLiteral>(
  query: SelectQueryBuilder<T>,
  alias: string,
  readerActorId: string,
): SelectQueryBuilder<T> {
  return query.andWhere(
    `(EXISTS (SELECT 1 FROM "actors" "open_remote_author"
        WHERE "open_remote_author"."id" = ${alias}.authorActorId
          AND "open_remote_author"."domain" IS NOT NULL)
      OR (${openAuthorAndWall(
        { author: `${alias}.authorActorId`, wall: `${alias}.wallActorId` },
        'open',
      )})
      OR (${alias}.wallActorId = ${alias}.authorActorId
        AND ${hiddenElsewhereSql(`${alias}.authorActorId`, 'open_hidden')}
        AND ${alias}.authorActorId IN (${friendIdsSql('openReader', 'open_friend')})))`,
    { openReader: readerActorId },
  );
}

export interface OutboxPage {
  items: Activity[];
  nextCursor: string | null;
}

/**
 * Whom a comment under a post on another server that isn't public is for
 * can't be told now (`FederatedPosts.notes()`): that server doesn't answer
 * with its author's followers collection (`cause`, from `followersOf()`),
 * or names none.
 */
export class ReadersUnknownError extends Error {
  constructor(options?: ErrorOptions) {
    super('The readers of a post on another server are unknown', options);
    this.name = 'ReadersUnknownError';
  }
}

/**
 * What a ReadersUnknownError is when it can't change: the author's server
 * says they are gone, or names no followers collection for them. Trying
 * again won't help; a fetch that failed (the cause of a plain
 * ReadersUnknownError) might.
 */
export class ReadersGoneError extends ReadersUnknownError {
  constructor() {
    super();
    this.name = 'ReadersGoneError';
  }
}

/** Posts as ActivityPub Notes, and the activities that carry them. */
@Injectable()
export class FederatedPosts {
  private readonly logger = new Logger('Federation');

  constructor(
    @InjectRepository(Post) private readonly posts: Repository<Post>,
    @InjectRepository(PostMedia)
    private readonly postMedia: Repository<PostMedia>,
    @InjectRepository(Actor) private readonly actors: Repository<Actor>,
    private readonly federatedActors: FederatedActors,
    private readonly stickers: StickersService,
    private readonly media: MediaService,
    private readonly i18n: I18nService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * A post other servers may see, or saw before it was deleted, those for
   * friends included (`whereFederable`): whoever uses it checks who it is
   * for (`notes()` addresses it). With `withHiddenAuthor`, also one whose
   * author hid their profile since (for its deletion).
   */
  async find(
    id: string,
    {
      withHiddenAuthor = false,
      groupMembers = false,
    }: { withHiddenAuthor?: boolean; groupMembers?: boolean } = {},
  ): Promise<Post | null> {
    if (!postIdSchema.safeParse(id).success) return null;
    return whereFederable(
      this.posts.createQueryBuilder('post').where('post.id = :id', { id }),
      'post',
      { friends: true, withHiddenAuthor, groupMembers },
    ).getOne();
  }

  /**
   * `/posts/{id}`: the Note, a Tombstone once deleted (410), or nothing.
   * What isn't for everyone (a post for friends, a comment under one, or
   * under a post from another server that isn't public) is served only to
   * whom its Note is addressed, asking with a signed request (authorized
   * fetch): a friend of the person whose friends it is for
   * (`isFriendIn()`), or the author of the post a comment replies to. To
   * anyone else it is nothing, as if it weren't there. Either answer
   * depends on who asks, so no shared cache may keep it; nor the 404 of
   * what isn't there, which would tell the two 404s apart. What is for
   * everyone is cached as before. While whom it is for can't be told (the
   * server of the post a comment is under doesn't answer, `notes()`), it
   * is served to nobody.
   */
  async object(
    ctx: RequestContext<void>,
    id: string,
  ): Promise<Note | Tombstone | null> {
    const post = await this.find(id);
    if (!post) {
      answerPrivately();
      return null;
    }
    let note: Note;
    try {
      [note] = await this.notes(ctx, [post]);
    } catch (error) {
      // Any other failure (the database's) fails the request, which other
      // servers try again; a 404 might pass for its deletion.
      if (!(error instanceof ReadersUnknownError)) throw error;
      logFailure(this.logger, 'Serving a post failed', error.cause ?? error);
      answerPrivately();
      return null;
    }
    const forEveryone = [...note.toIds, ...note.ccIds].some(
      (addressee) => addressee.href === PUBLIC_COLLECTION.href,
    );
    if (!forEveryone) answerPrivately();
    const allowed = await ctx.isSignedByAudience(note, {
      isMember: (addressee, actor) => this.isFriendIn(ctx, addressee, actor),
    });
    if (!allowed) return null;
    return post.deletedAt ? this.tombstone(post) : note;
  }

  /**
   * Whether `reader`, a person on another server, may read the post (not a
   * comment): other servers may see its author and its wall
   * (`whereOpenToOtherServers()`: neither is for people signed in here
   * only, unless the reader is the friend of a person who wrote it on
   * their own wall), and it is for them (`whereVisible()`, as for a person
   * here).
   * Never a wall_only one: those stay here, so nobody elsewhere has them.
   * A post stored from another server is read by whom that server lets
   * read it: anyone on that server may, as it has the post and speaks for
   * them.
   */
  async readableBy(post: Post, reader: Actor): Promise<boolean> {
    if (
      reader.domain !== null &&
      !post.deletedAt &&
      (await this.actors.existsBy({
        id: post.authorActorId,
        domain: reader.domain,
      }))
    ) {
      return true;
    }
    return whereVisible(
      whereOpenToOtherServers(
        this.posts
          .createQueryBuilder('post')
          .where('post.id = :id', { id: post.id })
          .andWhere(`post.visibility <> 'wall_only'`),
        'post',
        reader.id,
      ),
      'post',
      reader.id,
    ).getExists();
  }

  /**
   * Whether a reply addressed to `addressedTo` (the ids in its `to` and
   * `cc`) is for whoever reads `post`, as a comment under it is read: for
   * everyone (`as:Public`, listed or not); under a post that isn't public
   * where other servers have it (`visibilityElsewhere()`), also for its
   * author's followers collection, its readers, as comments under those
   * are addressed (`notes()`). So too under a public post a person here
   * wrote on their own wall: what went out while they hid their profile
   * stays for their friends where it went, after they open it again.
   * Never one for the people it names alone, nor one for its own author's
   * followers.
   */
  async isForReadersOf(
    ctx: Context<void>,
    post: Post,
    addressedTo: string[],
  ): Promise<boolean> {
    if (addressedTo.includes(PUBLIC_COLLECTION.href)) return true;
    const author = await this.actors.findOneBy({ id: post.authorActorId });
    const sentForFriends =
      author?.domain === null &&
      author.type === 'person' &&
      post.visibility === 'public' &&
      post.wallActorId === post.authorActorId;
    if (
      !sentForFriends &&
      (await this.visibilityElsewhereOf(post)) === 'public'
    )
      return false;
    const followers = author && (await this.followersOf(ctx, author));
    return !!followers && addressedTo.includes(followers.href);
  }

  /**
   * The followers collection of the person `author` is, to which their
   * posts for friends, and what is said under those, are addressed: theirs
   * here, or the one their actor document names on their own server
   * (fetched; Fedify keeps it a while). Null when they are gone there (404,
   * 410) or it names none there: a server speaks for its own collections
   * only, not for those of people here. Any other failure is thrown, so
   * that whoever asked can try again later. `signal` aborts the fetch.
   */
  async followersOf(
    ctx: Context<void>,
    author: Actor,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<URL | null> {
    if (author.domain === null) {
      return ctx.getFollowersUri(
        actorIdentifier({ type: author.type, name: author.username! }),
      );
    }
    let document: unknown;
    try {
      ({ document } = await ctx.documentLoader(author.uri, { signal }));
    } catch (error) {
      const status =
        error instanceof FetchError ? error.response?.status : undefined;
      if (status === 404 || status === 410) return null;
      throw error;
    }
    const actor = await ApObject.fromJsonLd(document, {
      documentLoader: (url) => ctx.documentLoader(url, { signal }),
      contextLoader: (url) => ctx.contextLoader(url, { signal }),
    }).catch(() => null);
    if (!isActor(actor) || actor.id?.href !== author.uri) return null;
    const followers = followersUrlSchema.safeParse(actor.followersId?.href);
    if (!followers.success) return null;
    const url = new URL(followers.data);
    return url.origin === new URL(author.uri).origin ? url : null;
  }

  /**
   * Whether `actor`, on another server, reads what is addressed to the
   * followers `collection` names: a friend (both follows accepted) of the
   * person here whose collection it is. Who only follows them reads no
   * post for friends.
   */
  private async isFriendIn(
    ctx: Context<void>,
    collection: URL,
    actor: ApActor,
  ): Promise<boolean> {
    const parsed = ctx.parseUri(collection);
    // A person who hid their profile too: their friends read it all the
    // same (`whereFederable`).
    const person =
      parsed?.type === 'followers'
        ? await this.federatedActors.find(parsed.identifier, {
            withHidden: true,
          })
        : null;
    if (person?.actor.type !== 'person' || !actor.id) return false;
    return this.actors
      .createQueryBuilder('reader')
      .where('reader.uri = :uri', { uri: actor.id.href })
      .andWhere('reader.domain IS NOT NULL')
      .andWhere(`reader.id IN (${friendIdsSql('personId')})`, {
        personId: person.actor.id,
      })
      .getExists();
  }

  /**
   * A page of an actor's outbox, newest first: a person's Creates of what
   * they wrote, anywhere; a group's Announces of what is on its wall, and
   * Creates of what it wrote itself (as FederationDelivery sends them). The
   * cursor is the last post id of the page before (`''`: the first page).
   */
  async outbox(
    ctx: Context<void>,
    owner: FederatedActor,
    cursor: string,
  ): Promise<OutboxPage | null> {
    if (cursor && !postIdSchema.safeParse(cursor).success) return null;
    const query = this.outboxQuery(owner);
    if (cursor) query.andWhere('post.id < :cursor', { cursor });
    const rows = await query
      .orderBy('post.id', 'DESC')
      .limit(OUTBOX_PAGE_SIZE + 1)
      .getMany();
    const page = rows.slice(0, OUTBOX_PAGE_SIZE);
    const notes = await this.notes(ctx, page);
    return {
      items: page.map((post, i) =>
        owner.actor.type === 'group' && post.authorActorId !== owner.actor.id
          ? this.announce(ctx, owner, post, notes[i])
          : this.create(post, notes[i]),
      ),
      nextCursor:
        rows.length > OUTBOX_PAGE_SIZE ? page[page.length - 1].id : null,
    };
  }

  outboxCount(owner: FederatedActor): Promise<number> {
    return this.outboxQuery(owner).getCount();
  }

  /** Posts other servers may see now, for NodeInfo; comments aren't counted. */
  count(): Promise<number> {
    return whereFederable(
      this.posts
        .createQueryBuilder('post')
        .where('post.deletedAt IS NULL')
        .andWhere('post.replyToPostId IS NULL'),
      'post',
    ).getCount();
  }

  /**
   * The posts as Notes, in their order. A comment is a reply to its post,
   * here or on another server, and is read under it: it has no wall.
   * Under a post on another server that isn't public, it is addressed to
   * the followers collection that server names for the post's author
   * (`followersOf()`), and throws ReadersUnknownError while that can't be
   * fetched, or ReadersGoneError when it names none. `signal` aborts what is fetched.
   * `hidden`: which of the authors of the posts, and of those they are
   * under, show their profile to signed-in people only, as whoever sends
   * them read it (`hiddenAmong()`), so that whom a Note is addressed to
   * and whom it goes to agree; read here when left out.
   */
  async notes(
    ctx: Context<void>,
    posts: Post[],
    {
      signal,
      hidden: knownHidden,
      addressed: withReaders = true,
    }: {
      signal?: AbortSignal;
      hidden?: ReadonlySet<string>;
      /** False: without whom they are for, which what carries them says. */
      addressed?: boolean;
    } = {},
  ): Promise<Note[]> {
    if (posts.length === 0) return [];
    const sharedIds = [
      ...new Set(posts.flatMap((post) => post.sharedPostId ?? [])),
    ];
    const parentIds = [
      ...new Set(posts.flatMap((post) => post.replyToPostId ?? [])),
    ];
    const parents = new Map(
      (parentIds.length > 0
        ? await this.posts.findBy({ id: In(parentIds) })
        : []
      ).map((parent) => [parent.id, parent]),
    );
    // The comments they answer, unless gone since.
    const answeredIds = [
      ...new Set(posts.flatMap((post) => post.replyToCommentId ?? [])),
    ];
    const answered = new Map(
      (answeredIds.length > 0
        ? await this.posts.findBy({
            id: In(answeredIds),
            deletedAt: IsNull(),
          })
        : []
      ).map((comment) => [comment.id, comment]),
    );
    const [actors, attached, shared, hidden] = await Promise.all([
      this.actors.findBy({
        id: In([
          ...new Set([
            ...posts.flatMap((p) => [p.authorActorId, p.wallActorId]),
            ...[...parents.values(), ...answered.values()].map(
              (each) => each.authorActorId,
            ),
          ]),
        ]),
      }),
      this.postMedia.find({
        where: { postId: In(posts.map((post) => post.id)) },
        order: { position: 'ASC' },
      }),
      sharedIds.length > 0 ? this.quotable(sharedIds) : [],
      knownHidden ??
        this.hiddenAmong(
          [...posts, ...parents.values()].map((p) => p.authorActorId),
        ),
    ]);
    const quotes = new Map(shared.map((post) => [post.id, post.uri]));
    const images = await this.media.images(attached.map((m) => m.mediaId));
    const stickers = await this.stickers.sent(posts);
    // The authors on other servers of the posts that aren't public which
    // comments here are under, with their followers collections.
    const followersElsewhere = new Map(
      await Promise.all(
        [
          ...new Set(
            [...parents.values()]
              .filter((parent) => withReaders && parent.visibility !== 'public')
              .map((parent) => parent.authorActorId),
          ),
        ]
          .map((id) => actors.find((a) => a.id === id)!)
          .filter((actor) => actor.domain !== null)
          .map(
            async (actor) =>
              [
                actor.id,
                await this.followersOf(ctx, actor, { signal }).catch(
                  (error: unknown) => {
                    throw new ReadersUnknownError({ cause: error });
                  },
                ),
              ] as const,
          ),
      ),
    );
    // A local actor by its address here; one on another server (a post's
    // author a comment replies to) by the id its server gave it.
    const uriOf = (actorId: string) => {
      const actor = actors.find((a) => a.id === actorId)!;
      return actor.domain === null
        ? ctx.getActorUri(
            actorIdentifier({ type: actor.type, name: actor.username! }),
          )
        : new URL(actor.uri);
    };
    const followersOf = (actorId: string) => {
      const actor = actors.find((a) => a.id === actorId)!;
      if (actor.domain === null) {
        return ctx.getFollowersUri(
          actorIdentifier({ type: actor.type, name: actor.username! }),
        );
      }
      const followers = followersElsewhere.get(actorId);
      if (!followers) throw new ReadersGoneError();
      return followers;
    };
    return posts.map((post) => {
      const parent = post.replyToPostId
        ? parents.get(post.replyToPostId)!
        : null;
      const parentAuthor = parent && uriOf(parent.authorActorId);
      const answers = answered.get(post.replyToCommentId ?? '');
      // On someone else's wall or a group's, the wall is the audience; the
      // group's too for what it wrote itself.
      const wallActor = actors.find((a) => a.id === post.wallActorId);
      const wall =
        parent ||
        (post.wallActorId === post.authorActorId && wallActor?.type !== 'group')
          ? null
          : uriOf(post.wallActorId);
      // Whom it is for is whom its post is for: the post itself, or the
      // one a comment is under, as other servers have it. Never as:Public
      // when that isn't everyone.
      const audience = parent ?? post;
      const audienceVisibility = visibilityElsewhere(
        audience,
        hidden.has(audience.authorActorId),
      );
      // A post for a group's members: to its members collection (not
      // served to anyone; the servers of its members read it), the group
      // named as its wall. Never as:Public, never anyone's followers.
      const forMembers =
        !parent &&
        post.visibility === 'followers' &&
        wallActor?.type === 'group';
      const addressed = forMembers
        ? {
            tos: [new URL(`${uriOf(post.wallActorId).href}/members`)],
            ccs: [uriOf(post.wallActorId)],
          }
        : audienceVisibility === 'public'
          ? {
              tos: [PUBLIC_COLLECTION],
              ccs: [
                // Of an author on another server (in a group here), whose
                // followers aren't told: none.
                ...(actors.find((a) => a.id === post.authorActorId)!.domain ===
                null
                  ? [followersOf(post.authorActorId)]
                  : []),
                ...(wall ? [wall] : []),
                ...(parentAuthor ? [parentAuthor] : []),
                ...(answers &&
                answers.authorActorId !== parent?.authorActorId &&
                answers.authorActorId !== post.authorActorId
                  ? [uriOf(answers.authorActorId)]
                  : []),
              ],
            }
          : // For the friends of a person, here or on another server, who
            // wrote it on their own wall (`whereFederable`, RemotePosts; a
            // public one too, of a person here who hid their profile):
            // their followers collection, which only their friends read
            // (here `isFriendIn()`, there as their server decides), and the
            // person, for a comment someone else wrote. Never to the person
            // alone: a reply for them alone is no comment for the post's
            // readers (`isForReadersOf()`).
            {
              tos: [
                followersOf(audience.authorActorId),
                ...(parent && parent.authorActorId !== post.authorActorId
                  ? [parentAuthor!]
                  : []),
              ],
              ccs: [],
            };
      const quote =
        (post.sharedPostId && quotes.get(post.sharedPostId)) || null;
      const content = this.contentOf(post, quote);
      return new Note({
        id: new URL(post.uri),
        attribution: uriOf(post.authorActorId),
        // The comment it answers; its post then in `context`, for a server
        // that never got that comment (RemotePosts.repliedTo()).
        replyTarget: parent ? new URL((answers ?? parent).uri) : null,
        ...(parent && answers && { contexts: [new URL(parent.uri)] }),
        // FEP-044f and Misskey's quotes; the RE: line is for servers without.
        quoteUrl: quote ? new URL(quote) : null,
        ...(withReaders && addressed),
        audience: wall,
        // No contentMap: the post's language isn't known, and documents
        // mustn't change with the Accept-Language of who fetches them.
        content,
        url: new URL(post.uri),
        published: toInstant(post.createdAt),
        updated: post.editedAt ? toInstant(post.editedAt) : null,
        attachments: [
          stickers.get(sentStickerOf(post)),
          ...attached
            .filter((m) => m.postId === post.id)
            .map((m) => images.get(m.mediaId)),
        ].flatMap((image) => {
          return image
            ? [
                new Document({
                  url: new URL(image.video?.url ?? image.url),
                  mediaType: image.video ? STORED_VIDEO_TYPE : STORED_TYPE,
                  width: image.width,
                  height: image.height,
                  name: image.altText,
                }),
              ]
            : [];
        }),
      });
    });
  }

  /**
   * `visibilityElsewhere()` of a post (not a comment) here: whom it is for
   * where other servers have it, its author looked up.
   */
  async visibilityElsewhereOf(post: Post): Promise<PostVisibility> {
    if (post.visibility !== 'public' || post.wallActorId !== post.authorActorId)
      return post.visibility;
    const hidden = await this.hiddenAmong([post.authorActorId]);
    return visibilityElsewhere(post, hidden.has(post.authorActorId));
  }

  /**
   * The author writing it, to their followers. As the next two, sent by
   * `sender` when that isn't its author: the group whose wall it is on,
   * for a member on another server.
   */
  create(post: Post, note: Note, sender = note.attributionId): Create {
    return new Create({
      id: new URL(`${post.uri}#create`),
      actor: sender,
      object: note,
      tos: note.toIds,
      ccs: note.ccIds,
      audience: note.audienceId,
      published: note.published,
    });
  }

  /** A group sharing a post on its wall with its followers (as Lemmy and others do). */
  announce(
    ctx: Context<void>,
    group: FederatedActor,
    post: Post,
    note: Note,
  ): Announce {
    return new Announce({
      id: new URL(`${post.uri}#announce`),
      actor: ctx.getActorUri(group.identifier),
      object: note,
      to: PUBLIC_COLLECTION,
      ccs: [ctx.getFollowersUri(group.identifier)],
      audience: ctx.getActorUri(group.identifier),
      published: note.published,
    });
  }

  /** An edit: one Update per version, so each has its own id. */
  update(post: Post, note: Note, sender = note.attributionId): Update {
    const version = (post.editedAt ?? post.createdAt).getTime();
    return new Update({
      id: new URL(`${post.uri}#update-${version}`),
      actor: sender,
      object: note,
      tos: note.toIds,
      ccs: note.ccIds,
      audience: note.audienceId,
      updated: note.updated,
    });
  }

  /**
   * The post is gone, sent as its author whoever deleted it, to whom its
   * Note was addressed: a comment under a post for friends tells only them.
   */
  delete(post: Post, note: Note, sender = note.attributionId): Delete {
    return new Delete({
      id: new URL(`${post.uri}#delete`),
      actor: sender,
      object: this.tombstone(post),
      tos: note.toIds,
      ccs: note.ccIds,
    });
  }

  /**
   * What the Notes of the posts `ids` say (`notes()`), by post: their
   * words, and for a share the post it quotes as its Note names it
   * (`quote`, its id), for the APIs between servers, which answer a post
   * as other servers read it over ActivityPub. Posts that aren't there are
   * left out.
   */
  async said(
    ids: string[],
  ): Promise<Map<string, { content: string; quote: string | null }>> {
    if (ids.length === 0) return new Map();
    const posts = await this.posts.find({
      select: { id: true, contentHtml: true, sharedPostId: true },
      where: { id: In(ids) },
    });
    const sharedIds = [
      ...new Set(posts.flatMap((post) => post.sharedPostId ?? [])),
    ];
    const quotes = new Map(
      (sharedIds.length > 0 ? await this.quotable(sharedIds) : []).map(
        (post) => [post.id, post.uri],
      ),
    );
    return new Map(
      posts.map((post) => {
        const quote =
          (post.sharedPostId && quotes.get(post.sharedPostId)) || null;
        return [post.id, { content: this.contentOf(post, quote), quote }];
      }),
    );
  }

  /**
   * A Note's content: the post's words, and for a share that quotes a post
   * (`quote`, `quotable()`) the line naming it, for servers that show no
   * quotes. A share without words whose post is gone or hidden from other
   * servers says so in a line rather than as an empty Note; the same line
   * whichever it is, so it tells nothing about why. A post of pictures
   * alone has no words: its attachments are what it says.
   */
  private contentOf(
    post: Pick<Post, 'contentHtml' | 'sharedPostId'>,
    quote: string | null,
  ): string {
    return quote
      ? `${post.contentHtml}<p class="quote-inline">RE: <a href="${escapeHtml(quote)}">${escapeHtml(quote)}</a></p>`
      : post.contentHtml || (post.sharedPostId ? this.unavailableHtml() : '');
  }

  /**
   * The live posts among `ids` that shares quote where other servers see
   * them: ours other servers may see (`whereFederable`), and public ones
   * from other servers, which their own servers serve to anyone, so naming
   * them tells nothing. Anything else is no longer available
   * (`unavailableHtml()`).
   */
  private async quotable(ids: string[]): Promise<Post[]> {
    const live = () =>
      this.posts
        .createQueryBuilder('post')
        .where('post.id IN (:...ids)', { ids })
        .andWhere('post.deletedAt IS NULL');
    const [ours, theirs] = await Promise.all([
      whereFederable(live(), 'post').getMany(),
      live()
        .andWhere(`post.visibility = 'public'`)
        .andWhere(
          `EXISTS (SELECT 1 FROM "actors" "quoted_author"
            WHERE "quoted_author"."id" = post.authorActorId
              AND "quoted_author"."domain" IS NOT NULL)`,
        )
        .getMany(),
    ]);
    return [...ours, ...theirs];
  }

  /**
   * In the instance's language, as documents mustn't change with who
   * fetches them (and a Note has no reader's language anyway).
   */
  private unavailableHtml(): string {
    const text = this.i18n.translate('federation.sharedPostUnavailable', {
      locale: this.config.get('DEFAULT_LOCALE', { infer: true }),
    });
    return `<p>${escapeHtml(String(text))}</p>`;
  }

  /**
   * Of the actors `ids`, the people here who show their profile to
   * signed-in people only (`hiddenElsewhereSql`).
   */
  /**
   * Which of the actors `ids` are people here who show their profile to
   * signed-in people only (`hiddenElsewhereSql`).
   */
  async hiddenAmong(ids: readonly string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Set();
    const rows = await this.actors
      .createQueryBuilder('actor')
      .select('actor.id', 'id')
      .where('actor.id IN (:...ids)', { ids: unique })
      .andWhere(hiddenElsewhereSql('actor.id'))
      .getRawMany<{ id: string }>();
    return new Set(rows.map((row) => row.id));
  }

  private tombstone(post: Post): Tombstone {
    return new Tombstone({
      id: new URL(post.uri),
      deleted: post.deletedAt ? toInstant(post.deletedAt) : null,
    });
  }

  private outboxQuery(owner: FederatedActor): SelectQueryBuilder<Post> {
    const column =
      owner.actor.type === 'group' ? 'post.wallActorId' : 'post.authorActorId';
    // Posts only: comments are read under their post, and a group's wall
    // holds the comments on its posts too.
    return whereFederable(
      this.posts
        .createQueryBuilder('post')
        .where(`${column} = :ownerId`, { ownerId: owner.actor.id })
        .andWhere('post.deletedAt IS NULL')
        .andWhere('post.replyToPostId IS NULL'),
      'post',
    );
  }
}
