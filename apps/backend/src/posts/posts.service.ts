import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthorizationService } from '@nestjs/authorization';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  Brackets,
  DataSource,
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
import type { User } from '../users/user.entity.js';
import { PostMedia } from './post-media.entity.js';
import type {
  CreatePostInput,
  PageQuery,
  UpdatePostInput,
} from './post.schemas.js';
import { whereVisible } from './post-visibility.js';
import { Post } from './post.entity.js';
import { PostPolicy } from './post.policy.js';
import { POST_EVENTS, type PostEvent } from './post.events.js';
import type { PostPage, PostView } from './post.views.js';
import { renderPlainText } from './render-post.js';
import { type Wall, WallsService } from './walls.service.js';

const postNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'POST_NOT_FOUND',
    'errors.posts.notFound',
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
        ? new AppException(
            HttpStatus.FORBIDDEN,
            'NOT_A_MEMBER',
            'errors.groups.notAMember',
          )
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
    return this.page(query, viewer, page);
  }

  /**
   * The signed-in user's feed: their own wall, all of it, and the walls of
   * the groups they're an active member of, less the posts meant to stay on
   * those walls (wall_only).
   */
  feed(user: User, page: PageQuery): Promise<PostPage> {
    const query = this.posts.createQueryBuilder('post').where(
      new Brackets((feed) =>
        feed.where('post.wallActorId = :me').orWhere(
          new Brackets((groups) =>
            groups
              .where(
                `post.wallActorId IN (SELECT "feed_member"."group_actor_id" FROM "group_members" "feed_member"
                  WHERE "feed_member"."member_actor_id" = :me AND "feed_member"."status" = 'active')`,
              )
              .andWhere(`post.visibility <> 'wall_only'`),
          ),
        ),
      ),
      { me: user.actorId },
    );
    return this.page(query, user, page);
  }

  async get(id: string, viewer: User | null): Promise<PostView> {
    const { post } = await this.visible(id, viewer);
    return this.viewOne(post, viewer);
  }

  /**
   * Posts whose text has `text` in it, case ignored, newest first: those
   * the viewer may read, on any wall.
   */
  search(viewer: User, text: string, page: PageQuery): Promise<PostPage> {
    const query = this.posts
      .createQueryBuilder('post')
      .where('post.contentSource ILIKE :pattern', {
        pattern: likePattern(text),
      });
    return this.page(query, viewer, page);
  }

  async update(
    user: User,
    id: string,
    input: UpdatePostInput,
  ): Promise<PostView> {
    const { post } = await this.visible(id, user);
    await this.authorization.authorize(PostPolicy, 'edit', user, post);
    const changes = {
      contentSource: input.content,
      contentHtml: renderPlainText(input.content),
    };
    // Only a live post changes: deleted since it was read, it's a 404, and
    // what the edit wrote is the answer, whatever happens to the row next.
    const { affected, raw } = await this.posts
      .createQueryBuilder()
      .update()
      .set({ ...changes, editedAt: () => 'now()' })
      .where({ id, deletedAt: IsNull() })
      .returning('edited_at')
      .execute();
    if (!affected) throw postNotFound();
    this.activity.record('post.edited', {
      userId: user.id,
      actorId: user.actorId,
      postId: id,
    });
    this.emit(POST_EVENTS.edited, id);
    const [{ edited_at: editedAt }] = raw as { edited_at: Date }[];
    return this.viewOne(Object.assign(post, changes, { editedAt }), user);
  }

  /**
   * Deletes for good what was written; the row stays, empty, so the post's
   * address can tell other servers it's gone.
   */
  async remove(user: User, id: string): Promise<void> {
    const { post, wall } = await this.visible(id, user);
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
      return true;
    });
    if (!deleted) throw postNotFound();
    this.activity.record('post.deleted', {
      userId: user.id,
      actorId: user.actorId,
      postId: id,
    });
    this.emit(POST_EVENTS.deleted, id);
  }

  /** After the change is committed; listeners run on their own (federation). */
  private emit(event: string, postId: string): void {
    this.events.emit(event, { postId } satisfies PostEvent);
  }

  /** A post the viewer may read, on a wall they may see; a 404 otherwise. */
  private async visible(
    id: string,
    viewer: User | null,
  ): Promise<{ post: Post; wall: Wall }> {
    const post = await this.posts.findOneBy({ id });
    if (!post || post.deletedAt) throw postNotFound();
    const wall = await this.walls.byActorId(post.wallActorId, viewer);
    if (
      !wall ||
      !(await this.authorization.can(
        PostPolicy,
        'view',
        viewer,
        post,
        wall.role,
      ))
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
    const [actors, attached, roles] = await Promise.all([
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
        permissions: viewer
          ? {
              edit: await this.authorization.can(
                PostPolicy,
                'edit',
                viewer,
                post,
              ),
              delete: await this.authorization.can(
                PostPolicy,
                'delete',
                viewer,
                post,
                roles.get(post.wallActorId) ?? null,
              ),
            }
          : { edit: false, delete: false },
      })),
    );
  }
}
