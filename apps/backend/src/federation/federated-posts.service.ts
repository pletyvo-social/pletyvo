import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { I18nService } from '@nestjs/i18n';
import { InjectRepository } from '@nestjs/typeorm';
import type { Context } from '@fedify/fedify';
import {
  type Activity,
  Announce,
  Create,
  Delete,
  Document,
  Note,
  PUBLIC_COLLECTION,
  Tombstone,
  Update,
} from '@fedify/vocab';
import {
  In,
  type ObjectLiteral,
  Repository,
  type SelectQueryBuilder,
} from 'typeorm';
import { z } from 'zod';
import { Actor } from '../actors/actor.entity.js';
import type { Env } from '../config/env.schema.js';
import { MediaService } from '../media/media.service.js';
import { PostMedia } from '../posts/post-media.entity.js';
import { Post } from '../posts/post.entity.js';
import { escapeHtml } from '../posts/render-post.js';
import { actorIdentifier } from './actor-identifier.js';
import type { FederatedActor } from './federated-actors.service.js';
import { OUTBOX_PAGE_SIZE } from './federation-names.js';
import { toInstant } from './temporal.js';

/** A post id in one of our addresses, as other servers send it back. */
export const postIdSchema = z.uuid();

/**
 * Limits a query on posts (`alias`) to those other servers may see, deleted
 * ones included: `public` ones (never `wall_only`; `followers` ones wait for
 * followers-only delivery), written by a person whose profile is open to
 * everyone, on their own wall, a group's, or the wall of another person
 * whose profile is open to everyone. That is what an anonymous visitor of
 * the web app sees (`whereVisible`, `WallsService`), less what stays on the
 * wall, less posts whose author other servers can't look up, and less
 * comments, which don't federate yet.
 */
export function whereFederable<T extends ObjectLiteral>(
  query: SelectQueryBuilder<T>,
  alias: string,
): SelectQueryBuilder<T> {
  // profile_visibility as ProfilePolicy.view reads it for no viewer.
  const openProfile = (column: string, as: string) =>
    `EXISTS (SELECT 1 FROM "profile_settings" "${as}"
      WHERE "${as}"."actor_id" = ${column} AND "${as}"."profile_visibility" = 'everyone')`;
  return query
    .andWhere(`${alias}.replyToPostId IS NULL`)
    .andWhere(`${alias}.visibility = 'public'`)
    .andWhere(openProfile(`${alias}.authorActorId`, 'federable_author'))
    .andWhere(
      `(${alias}.wallActorId = ${alias}.authorActorId
        OR EXISTS (SELECT 1 FROM "groups" "federable_group" WHERE "federable_group"."actor_id" = ${alias}.wallActorId)
        OR ${openProfile(`${alias}.wallActorId`, 'federable_wall')})`,
    );
}

export interface OutboxPage {
  items: Activity[];
  nextCursor: string | null;
}

/** Posts as ActivityPub Notes, and the activities that carry them. */
@Injectable()
export class FederatedPosts {
  constructor(
    @InjectRepository(Post) private readonly posts: Repository<Post>,
    @InjectRepository(PostMedia)
    private readonly postMedia: Repository<PostMedia>,
    @InjectRepository(Actor) private readonly actors: Repository<Actor>,
    private readonly media: MediaService,
    private readonly i18n: I18nService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** A post other servers may see, or saw before it was deleted. */
  async find(id: string): Promise<Post | null> {
    if (!postIdSchema.safeParse(id).success) return null;
    return whereFederable(
      this.posts.createQueryBuilder('post').where('post.id = :id', { id }),
      'post',
    ).getOne();
  }

  /** `/posts/{id}`: the Note, a Tombstone once deleted (410), or nothing. */
  async object(
    ctx: Context<void>,
    id: string,
  ): Promise<Note | Tombstone | null> {
    const post = await this.find(id);
    if (!post) return null;
    if (post.deletedAt) return this.tombstone(post);
    const [note] = await this.notes(ctx, [post]);
    return note;
  }

  /**
   * A page of an actor's outbox, newest first: a person's Creates of what
   * they wrote, anywhere; a group's Announces of what is on its wall. The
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
        owner.actor.type === 'group'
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

  /** Posts other servers may see now, for NodeInfo. */
  count(): Promise<number> {
    return whereFederable(
      this.posts.createQueryBuilder('post').where('post.deletedAt IS NULL'),
      'post',
    ).getCount();
  }

  /** The posts as Notes, in their order. */
  async notes(ctx: Context<void>, posts: Post[]): Promise<Note[]> {
    if (posts.length === 0) return [];
    const sharedIds = [
      ...new Set(posts.flatMap((post) => post.sharedPostId ?? [])),
    ];
    const [actors, attached, shared] = await Promise.all([
      this.actors.findBy({
        id: In([
          ...new Set(posts.flatMap((p) => [p.authorActorId, p.wallActorId])),
        ]),
      }),
      this.postMedia.find({
        where: { postId: In(posts.map((post) => post.id)) },
        order: { position: 'ASC' },
      }),
      // What shares quote, where other servers may see it.
      sharedIds.length > 0
        ? whereFederable(
            this.posts
              .createQueryBuilder('post')
              .where('post.id IN (:...sharedIds)', { sharedIds })
              .andWhere('post.deletedAt IS NULL'),
            'post',
          ).getMany()
        : [],
    ]);
    const quotes = new Map(shared.map((post) => [post.id, post.uri]));
    const images = await this.media.images(attached.map((m) => m.mediaId));
    const uriOf = (actorId: string) => {
      const actor = actors.find((a) => a.id === actorId)!;
      return ctx.getActorUri(
        actorIdentifier({ type: actor.type, name: actor.username! }),
      );
    };
    const followersOf = (actorId: string) => {
      const actor = actors.find((a) => a.id === actorId)!;
      return ctx.getFollowersUri(
        actorIdentifier({ type: actor.type, name: actor.username! }),
      );
    };
    return posts.map((post) => {
      // On someone else's wall or a group's, the wall is the audience.
      const wall =
        post.wallActorId === post.authorActorId
          ? null
          : uriOf(post.wallActorId);
      const quote = post.sharedPostId && quotes.get(post.sharedPostId);
      // A live post without words is a share. When what it shares is gone
      // or hidden from other servers, a line says so rather than an empty
      // Note; the same line whichever it is, so it tells nothing about why.
      const content = quote
        ? `${post.contentHtml}<p class="quote-inline">RE: <a href="${escapeHtml(quote)}">${escapeHtml(quote)}</a></p>`
        : post.contentHtml || this.unavailableHtml();
      return new Note({
        id: new URL(post.uri),
        attribution: uriOf(post.authorActorId),
        // FEP-044f and Misskey's quotes; the RE: line is for servers without.
        quoteUrl: quote ? new URL(quote) : null,
        to: PUBLIC_COLLECTION,
        ccs: [followersOf(post.authorActorId), ...(wall ? [wall] : [])],
        audience: wall,
        // No contentMap: the post's language isn't known, and documents
        // mustn't change with the Accept-Language of who fetches them.
        content,
        url: new URL(post.uri),
        published: toInstant(post.createdAt),
        updated: post.editedAt ? toInstant(post.editedAt) : null,
        attachments: attached
          .filter((m) => m.postId === post.id)
          .flatMap((m) => {
            const image = images.get(m.mediaId);
            return image
              ? [
                  new Document({
                    url: new URL(image.url),
                    mediaType: 'image/webp',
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

  /** The author writing it, to their followers. */
  create(post: Post, note: Note): Create {
    return new Create({
      id: new URL(`${post.uri}#create`),
      actor: note.attributionId,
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
  update(post: Post, note: Note): Update {
    const version = (post.editedAt ?? post.createdAt).getTime();
    return new Update({
      id: new URL(`${post.uri}#update-${version}`),
      actor: note.attributionId,
      object: note,
      tos: note.toIds,
      ccs: note.ccIds,
      audience: note.audienceId,
      updated: note.updated,
    });
  }

  /** The post is gone, sent as its author whoever deleted it. */
  delete(ctx: Context<void>, post: Post, author: FederatedActor): Delete {
    return new Delete({
      id: new URL(`${post.uri}#delete`),
      actor: ctx.getActorUri(author.identifier),
      object: this.tombstone(post),
      to: PUBLIC_COLLECTION,
      ccs: [ctx.getFollowersUri(author.identifier)],
    });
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

  private tombstone(post: Post): Tombstone {
    return new Tombstone({
      id: new URL(post.uri),
      deleted: post.deletedAt ? toInstant(post.deletedAt) : null,
    });
  }

  private outboxQuery(owner: FederatedActor): SelectQueryBuilder<Post> {
    const column =
      owner.actor.type === 'group' ? 'post.wallActorId' : 'post.authorActorId';
    return whereFederable(
      this.posts
        .createQueryBuilder('post')
        .where(`${column} = :ownerId`, { ownerId: owner.actor.id })
        .andWhere('post.deletedAt IS NULL'),
      'post',
    );
  }
}
