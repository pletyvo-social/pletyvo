import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthorizationService } from '@nestjs/authorization';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  Brackets,
  DataSource,
  type EntityManager,
  In,
  IsNull,
  Repository,
  type SelectQueryBuilder,
} from 'typeorm';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { likePattern } from '../common/like-pattern.js';
import { newId } from '../common/ids.js';
import { GroupsService } from '../groups/groups.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { MediaService } from '../media/media.service.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { GroupRole } from '../groups/group-options.js';
import type { User } from '../users/user.entity.js';
import { PostMedia } from './post-media.entity.js';
import type {
  CreateCommentInput,
  CreatePostInput,
  PageQuery,
  UpdatePostInput,
} from './post.schemas.js';
import { MAX_COMMENT_LENGTH } from './post-options.js';
import {
  friendIdsSql,
  whereTopLevel,
  whereVisible,
} from './post-visibility.js';
import { Post } from './post.entity.js';
import { PostPolicy } from './post.policy.js';
import { POST_EVENTS, type PostEvent } from './post.events.js';
import type {
  CommentPage,
  CommentView,
  PostPage,
  PostView,
} from './post.views.js';
import { renderPlainText } from './render-post.js';
import { type Wall, WallsService } from './walls.service.js';

const postNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'POST_NOT_FOUND',
    'errors.posts.notFound',
  );

const notAMember = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    'NOT_A_MEMBER',
    'errors.groups.notAMember',
  );

@Injectable()
export class PostsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(Post) private readonly posts: Repository<Post>,
    @InjectRepository(PostMedia)
    private readonly postMedia: Repository<PostMedia>,
    private readonly media: MediaService,
    private readonly walls: WallsService,
    private readonly groups: GroupsService,
    private readonly profiles: ProfilesService,
    private readonly urls: InstanceUrls,
    private readonly authorization: AuthorizationService,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
  ) {}

  async createOnWall(
    user: User,
    wallName: string,
    input: CreatePostInput,
  ): Promise<PostView> {
    const wall = await this.walls.byName(wallName, user);
    if (
      !(await this.authorization.can(
        PostPolicy,
        'writeOnWall',
        user,
        wall.rules,
      ))
    ) {
      // Outside a group, joining comes first; a member it still refuses
      // (an admins-only group) or a person's closed wall is just closed.
      throw wall.rules.type === 'group' && wall.rules.role === null
        ? notAMember()
        : new AppException(
            HttpStatus.FORBIDDEN,
            'WALL_CLOSED',
            'errors.posts.wallClosed',
          );
    }
    const id = newId();
    await this.db.transaction(async (manager) => {
      await this.media.claim(
        manager,
        user.actorId,
        input.mediaIds,
        'post_image',
      );
      await manager.insert(Post, {
        id,
        uri: this.urls.post(id),
        authorActorId: user.actorId,
        wallActorId: wall.actor.id,
        contentSource: input.content,
        contentHtml: renderPlainText(input.content),
        visibility: input.visibility,
      });
      if (input.mediaIds.length > 0) {
        await manager.insert(
          PostMedia,
          input.mediaIds.map((mediaId, position) => ({
            postId: id,
            mediaId,
            position,
          })),
        );
      }
    });
    this.activity.record('post.created', {
      userId: user.id,
      actorId: user.actorId,
      postId: id,
    });
    this.emit(POST_EVENTS.created, id);
    return this.viewOne(await this.posts.findOneByOrFail({ id }), user);
  }

  /** A wall, newest first, as the viewer may see it. */
  async wall(
    wallName: string,
    viewer: User | null,
    page: PageQuery,
  ): Promise<PostPage> {
    const { actor } = await this.walls.byName(wallName, viewer);
    const query = this.posts
      .createQueryBuilder('post')
      .where('post.wallActorId = :wall', { wall: actor.id });
    return this.page(whereTopLevel(query, 'post'), viewer, page);
  }

  /**
   * The signed-in user's feed: their own wall, all of it, and the walls of
   * their friends and of the groups they're an active member of, less the
   * posts meant to stay on those walls (wall_only). Of the rest, only what
   * the user may read on those walls (`whereVisible()`, through `page()`):
   * from a friend's wall, `followers` posts the friend wrote there, not
   * what others wrote there for the friend alone.
   */
  feed(user: User, page: PageQuery): Promise<PostPage> {
    const query = this.posts.createQueryBuilder('post').where(
      new Brackets((feed) =>
        feed.where('post.wallActorId = :me').orWhere(
          new Brackets((others) =>
            others
              .where(
                new Brackets((walls) =>
                  walls
                    .where(
                      `post.wallActorId IN (SELECT "feed_member"."group_actor_id" FROM "group_members" "feed_member"
                        WHERE "feed_member"."member_actor_id" = :me AND "feed_member"."status" = 'active')`,
                    )
                    .orWhere(
                      `post.wallActorId IN (${friendIdsSql('me', 'feed_friend')})`,
                    ),
                ),
              )
              .andWhere(`post.visibility <> 'wall_only'`),
          ),
        ),
      ),
      { me: user.actorId },
    );
    return this.page(whereTopLevel(query, 'post'), user, page);
  }

  /**
   * Comments on a post the user may read: on its wall, with its visibility,
   * so whoever reads the post reads them. A comment has no comments.
   */
  async createComment(
    user: User,
    postId: string,
    input: CreateCommentInput,
  ): Promise<CommentView> {
    const { post, wall } = await this.visible(postId, user);
    if (post.replyToPostId) throw postNotFound();
    if (
      !(await this.authorization.can(
        PostPolicy,
        'comment',
        user,
        wall.rules.type,
        wall.role,
      ))
    ) {
      throw notAMember();
    }
    const id = newId();
    await this.db.transaction(async (manager) => {
      await lockLivePost(manager, post.id);
      await manager.insert(Post, {
        id,
        uri: this.urls.post(id),
        authorActorId: user.actorId,
        wallActorId: post.wallActorId,
        contentSource: input.content,
        contentHtml: renderPlainText(input.content),
        visibility: post.visibility,
        replyToPostId: post.id,
      });
    });
    this.activity.record('comment.created', {
      userId: user.id,
      actorId: user.actorId,
      postId: post.id,
      commentId: id,
    });
    const [view] = await this.commentViews(
      [await this.posts.findOneByOrFail({ id })],
      user,
    );
    return view;
  }

  /** A post's comments, newest first, if the viewer may read the post. */
  async comments(
    postId: string,
    viewer: User | null,
    { cursor, limit }: PageQuery,
  ): Promise<CommentPage> {
    const { post } = await this.visible(postId, viewer);
    if (post.replyToPostId) throw postNotFound();
    const query = this.posts
      .createQueryBuilder('comment')
      .where('comment.replyToPostId = :post', { post: post.id })
      .andWhere('comment.deletedAt IS NULL');
    if (cursor) query.andWhere('comment.id < :cursor', { cursor });
    const rows = await query
      .orderBy('comment.id', 'DESC')
      .limit(limit + 1)
      .getMany();
    const items = rows.slice(0, limit);
    return {
      items: await this.commentViews(items, viewer),
      nextCursor: rows.length > limit ? items[items.length - 1].id : null,
    };
  }

  async get(id: string, viewer: User | null): Promise<PostView> {
    const { post } = await this.visible(id, viewer);
    return this.viewOne(post, viewer);
  }

  /**
   * Posts whose text has `text` in it, case ignored, newest first: those
   * the viewer may read, on any wall. Comments are read under their post,
   * and wall_only posts stay on their wall, so neither is found here.
   */
  search(viewer: User, text: string, page: PageQuery): Promise<PostPage> {
    const query = this.posts
      .createQueryBuilder('post')
      .where('post.contentSource ILIKE :pattern', {
        pattern: likePattern(text),
      })
      .andWhere(`post.visibility <> 'wall_only'`);
    return this.page(whereTopLevel(query, 'post'), viewer, page);
  }

  async update(
    user: User,
    id: string,
    input: UpdatePostInput,
  ): Promise<PostView> {
    const { post } = await this.visible(id, user);
    await this.authorization.authorize(PostPolicy, 'edit', user, post);
    // Code points, as the create schema and the form count them.
    if (
      post.replyToPostId &&
      Array.from(input.content).length > MAX_COMMENT_LENGTH
    ) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'COMMENT_TOO_LONG',
        'errors.posts.commentTooLong',
        { max: MAX_COMMENT_LENGTH },
      );
    }
    const changes = {
      contentSource: input.content,
      contentHtml: renderPlainText(input.content),
    };
    // Only a live post changes: deleted since it was read, it's a 404, and
    // what the edit wrote is the answer, whatever happens to the row next.
    // A comment changes only while its post is live too.
    const { affected, raw } = await this.db.transaction(async (manager) => {
      if (post.replyToPostId) {
        await lockLivePost(manager, post.replyToPostId);
      }
      return manager
        .createQueryBuilder()
        .update(Post)
        .set({ ...changes, editedAt: () => 'now()' })
        .where({ id, deletedAt: IsNull() })
        .returning('edited_at')
        .execute();
    });
    if (!affected) throw postNotFound();
    this.record(post, 'edited', user);
    const [{ edited_at: editedAt }] = raw as { edited_at: Date }[];
    return this.viewOne(Object.assign(post, changes, { editedAt }), user);
  }

  /**
   * Deletes for good what was written; the row stays, empty, so the post's
   * address can tell other servers it's gone.
   */
  async remove(user: User, id: string): Promise<void> {
    // Its author may always delete a comment, even one under a post they
    // can no longer read (they left the group).
    const { post, wall } = await this.visible(id, user, { ownComment: true });
    await this.authorization.authorize(
      PostPolicy,
      'delete',
      user,
      post,
      wall.role,
    );
    // Of concurrent deletions, one empties the row; the others find nothing.
    const deleted = await this.db.transaction(async (manager) => {
      const { affected } = await manager.update(
        Post,
        { id, deletedAt: IsNull() },
        { contentSource: '', contentHtml: '', deletedAt: () => 'now()' },
      );
      if (!affected) return false;
      await manager.delete(PostMedia, { postId: id });
      // Its comments go with it. Comments written meanwhile waited for the
      // post's row (lockLivePost), so this sees them too.
      await manager.update(
        Post,
        { replyToPostId: id, deletedAt: IsNull() },
        { contentSource: '', contentHtml: '', deletedAt: () => 'now()' },
      );
      return true;
    });
    if (!deleted) throw postNotFound();
    this.record(post, 'deleted', user);
  }

  /**
   * Logs an edit or deletion, of a post or a comment; a post's goes on to
   * its listeners. (Comments don't federate yet.)
   */
  private record(post: Post, change: 'edited' | 'deleted', user: User): void {
    const ids = { userId: user.id, actorId: user.actorId };
    if (post.replyToPostId) {
      this.activity.record(`comment.${change}`, {
        ...ids,
        postId: post.replyToPostId,
        commentId: post.id,
      });
      return;
    }
    this.activity.record(`post.${change}`, { ...ids, postId: post.id });
    this.emit(POST_EVENTS[change], post.id);
  }

  /** After the change is committed; listeners run on their own (federation). */
  private emit(event: string, postId: string): void {
    this.events.emit(event, { postId } satisfies PostEvent);
  }

  /**
   * A post the viewer may read, on a wall they may see; a 404 otherwise. A
   * comment goes with its post: once that's deleted, so are its comments.
   */
  private async visible(
    id: string,
    viewer: User | null,
    { ownComment = false } = {},
  ): Promise<{ post: Post; wall: Wall }> {
    const post = await this.posts.findOneBy({ id });
    if (!post || post.deletedAt) throw postNotFound();
    // A comment is read by whoever may read its post, not by its own author.
    const parent = post.replyToPostId
      ? await this.posts.findOneBy({
          id: post.replyToPostId,
          deletedAt: IsNull(),
        })
      : post;
    if (!parent) throw postNotFound();
    const own =
      ownComment &&
      post.replyToPostId !== null &&
      post.authorActorId === viewer?.actorId;
    const wall = await this.walls.byActorId(parent.wallActorId, viewer);
    if (
      !wall ||
      !(
        own ||
        (await this.authorization.can(
          PostPolicy,
          'view',
          viewer,
          parent,
          wall.role,
          wall.friend,
        ))
      )
    ) {
      throw postNotFound();
    }
    return { post, wall };
  }

  private async page(
    query: SelectQueryBuilder<Post>,
    viewer: User | null,
    { cursor, limit }: PageQuery,
  ): Promise<PostPage> {
    whereVisible(query, 'post', viewer?.actorId ?? null);
    if (cursor) query.andWhere('post.id < :cursor', { cursor });
    // One extra row says whether there is a next page.
    const rows = await query
      .orderBy('post.id', 'DESC')
      .limit(limit + 1)
      .getMany();
    const items = rows.slice(0, limit);
    return {
      items: await this.views(items, viewer),
      nextCursor: rows.length > limit ? items[items.length - 1].id : null,
    };
  }

  private async viewOne(post: Post, viewer: User | null): Promise<PostView> {
    const [view] = await this.views([post], viewer);
    return view;
  }

  private async views(posts: Post[], viewer: User | null): Promise<PostView[]> {
    if (posts.length === 0) return [];
    const [actors, attached, roles, comments] = await Promise.all([
      this.profiles.summaries(
        posts.flatMap((post) => [post.authorActorId, post.wallActorId]),
      ),
      this.postMedia.find({
        where: { postId: In(posts.map((post) => post.id)) },
        order: { position: 'ASC' },
      }),
      this.groups.rolesOf(
        viewer?.actorId ?? null,
        posts.map((post) => post.wallActorId),
      ),
      this.commentCounts(posts.map((post) => post.id)),
    ]);
    const images = await this.media.images(attached.map((m) => m.mediaId));
    return Promise.all(
      posts.map(async (post) => ({
        id: post.id,
        url: post.uri,
        author: actors.get(post.authorActorId)!,
        wall: actors.get(post.wallActorId)!,
        content: post.contentHtml,
        text: post.contentSource,
        visibility: post.visibility,
        media: attached
          .filter((m) => m.postId === post.id)
          .flatMap((m) => images.get(m.mediaId) ?? []),
        createdAt: post.createdAt,
        editedAt: post.editedAt,
        comments: comments.get(post.id) ?? 0,
        permissions: viewer
          ? {
              ...(await this.permissions(viewer, post, roles)),
              comment:
                !post.replyToPostId &&
                (await this.authorization.can(
                  PostPolicy,
                  'comment',
                  viewer,
                  actors.get(post.wallActorId)!.type === 'group'
                    ? 'group'
                    : 'person',
                  roles.get(post.wallActorId) ?? null,
                )),
            }
          : { edit: false, delete: false, comment: false },
      })),
    );
  }

  private async commentViews(
    comments: Post[],
    viewer: User | null,
  ): Promise<CommentView[]> {
    if (comments.length === 0) return [];
    const [actors, roles] = await Promise.all([
      this.profiles.summaries(comments.map((comment) => comment.authorActorId)),
      this.groups.rolesOf(
        viewer?.actorId ?? null,
        comments.map((comment) => comment.wallActorId),
      ),
    ]);
    return Promise.all(
      comments.map(async (comment) => ({
        id: comment.id,
        postId: comment.replyToPostId!,
        author: actors.get(comment.authorActorId)!,
        content: comment.contentHtml,
        text: comment.contentSource,
        createdAt: comment.createdAt,
        editedAt: comment.editedAt,
        permissions: viewer
          ? await this.permissions(viewer, comment, roles)
          : { edit: false, delete: false },
      })),
    );
  }

  /** What the viewer may do with a post or comment; `roles` by group wall. */
  private async permissions(
    viewer: User,
    post: Post,
    roles: Map<string, GroupRole>,
  ): Promise<{ edit: boolean; delete: boolean }> {
    return {
      edit: await this.authorization.can(PostPolicy, 'edit', viewer, post),
      delete: await this.authorization.can(
        PostPolicy,
        'delete',
        viewer,
        post,
        roles.get(post.wallActorId) ?? null,
      ),
    };
  }

  /** Live comments under each post, by post id. */
  private async commentCounts(postIds: string[]): Promise<Map<string, number>> {
    const rows = await this.posts
      .createQueryBuilder('comment')
      .select('comment.replyToPostId', 'postId')
      .addSelect('COUNT(*)::int', 'count')
      .where('comment.replyToPostId IN (:...postIds)', { postIds })
      .andWhere('comment.deletedAt IS NULL')
      .groupBy('comment.replyToPostId')
      .getRawMany<{ postId: string; count: number }>();
    return new Map(rows.map((row) => [row.postId, row.count]));
  }
}

/**
 * Holds a post as live until the transaction ends, so it isn't deleted
 * while a comment is written under it; a 404 if it's gone already. Its
 * deletion locks the same row, then deletes the comments it finds.
 */
async function lockLivePost(manager: EntityManager, id: string): Promise<void> {
  const live = await manager
    .createQueryBuilder(Post, 'post')
    .select('post.id')
    .where({ id, deletedAt: IsNull() })
    .setLock('pessimistic_read')
    .getOne();
  if (!live) throw postNotFound();
}
