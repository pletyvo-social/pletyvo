import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthorizationService } from '@nestjs/authorization';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  In,
  IsNull,
  Repository,
  type SelectQueryBuilder,
} from 'typeorm';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { newId } from '../common/ids.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import {
  type ActorSummary,
  ProfilesService,
} from '../profiles/profiles.service.js';
import type { User } from '../users/user.entity.js';
import type { PostVisibility } from './post-options.js';
import { PostMedia } from './post-media.entity.js';
import type {
  CreatePostInput,
  PageQuery,
  UpdatePostInput,
} from './post.schemas.js';
import { whereVisible } from './post-visibility.js';
import { Post } from './post.entity.js';
import { PostPolicy } from './post.policy.js';
import { renderPlainText } from './render-post.js';

/** A post as one viewer sees it: "author → on wall" plus what they may do with it. */
export interface PostView {
  id: string;
  /** The ActivityPub id. */
  url: string;
  author: ActorSummary;
  wall: ActorSummary;
  /** Safe HTML: escaped text, paragraphs, links. */
  content: string;
  /** The text as written, for editing. */
  text: string | null;
  visibility: PostVisibility;
  mediaIds: string[];
  createdAt: Date;
  editedAt: Date | null;
  permissions: { edit: boolean; delete: boolean };
}

export interface PostPage {
  items: PostView[];
  /** Pass as `cursor` for the next, older page; null on the last one. */
  nextCursor: string | null;
}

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
    @InjectRepository(PostMedia) private readonly media: Repository<PostMedia>,
    private readonly profiles: ProfilesService,
    private readonly urls: InstanceUrls,
    private readonly authorization: AuthorizationService,
    private readonly activity: ActivityLog,
  ) {}

  async createOnWall(
    user: User,
    wallName: string,
    input: CreatePostInput,
  ): Promise<PostView> {
    const { actor: wall, settings } = await this.profiles.visibleWall(
      wallName,
      user,
    );
    if (
      !(await this.authorization.can(PostPolicy, 'writeOnWall', user, settings))
    ) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'WALL_CLOSED',
        'errors.posts.wallClosed',
      );
    }
    const id = newId();
    await this.posts.insert({
      id,
      uri: this.urls.post(id),
      authorActorId: user.actorId,
      wallActorId: wall.id,
      contentSource: input.content,
      contentHtml: renderPlainText(input.content),
      visibility: input.visibility,
    });
    this.activity.record('post.created', {
      userId: user.id,
      actorId: user.actorId,
      postId: id,
    });
    return this.viewOne(await this.posts.findOneByOrFail({ id }), user);
  }

  /** A wall, newest first, as the viewer may see it. */
  async wall(
    wallName: string,
    viewer: User | null,
    page: PageQuery,
  ): Promise<PostPage> {
    const { actor } = await this.profiles.visibleWall(wallName, viewer);
    const query = this.posts
      .createQueryBuilder('post')
      .where('post.wallActorId = :wall', { wall: actor.id });
    return this.page(query, viewer, page);
  }

  /** The signed-in user's feed: their own wall for now; their groups join in stage 5. */
  feed(user: User, page: PageQuery): Promise<PostPage> {
    const query = this.posts
      .createQueryBuilder('post')
      .where('post.wallActorId = :wall', { wall: user.actorId });
    return this.page(query, user, page);
  }

  async get(id: string, viewer: User | null): Promise<PostView> {
    return this.viewOne(await this.visible(id, viewer), viewer);
  }

  async update(
    user: User,
    id: string,
    input: UpdatePostInput,
  ): Promise<PostView> {
    const post = await this.visible(id, user);
    await this.authorization.authorize(PostPolicy, 'edit', user, post);
    await this.posts.update(
      { id, deletedAt: IsNull() },
      {
        contentSource: input.content,
        contentHtml: renderPlainText(input.content),
        editedAt: () => 'now()',
      },
    );
    this.activity.record('post.edited', {
      userId: user.id,
      actorId: user.actorId,
      postId: id,
    });
    return this.viewOne(await this.posts.findOneByOrFail({ id }), user);
  }

  /**
   * Deletes for good what was written; the row stays, empty, so the post's
   * address can tell other servers it's gone.
   */
  async remove(user: User, id: string): Promise<void> {
    const post = await this.visible(id, user);
    await this.authorization.authorize(PostPolicy, 'delete', user, post);
    await this.db.transaction(async (manager) => {
      await manager.delete(PostMedia, { postId: id });
      await manager.update(
        Post,
        { id },
        { contentSource: '', contentHtml: '', deletedAt: () => 'now()' },
      );
    });
    this.activity.record('post.deleted', {
      userId: user.id,
      actorId: user.actorId,
      postId: id,
    });
  }

  /** A post the viewer may read, on a wall they may see; a 404 otherwise. */
  private async visible(id: string, viewer: User | null): Promise<Post> {
    const post = await this.posts.findOneBy({ id });
    if (!post || post.deletedAt) throw postNotFound();
    if (!(await this.profiles.canSeeWall(post.wallActorId, viewer)))
      throw postNotFound();
    if (!(await this.authorization.can(PostPolicy, 'view', viewer, post)))
      throw postNotFound();
    return post;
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
    const [actors, media] = await Promise.all([
      this.profiles.summaries(
        posts.flatMap((post) => [post.authorActorId, post.wallActorId]),
      ),
      this.media.find({
        where: { postId: In(posts.map((post) => post.id)) },
        order: { position: 'ASC' },
      }),
    ]);
    return Promise.all(
      posts.map(async (post) => ({
        id: post.id,
        url: post.uri,
        author: actors.get(post.authorActorId)!,
        wall: actors.get(post.wallActorId)!,
        content: post.contentHtml,
        text: post.contentSource,
        visibility: post.visibility,
        mediaIds: media
          .filter((m) => m.postId === post.id)
          .map((m) => m.mediaId),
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
              ),
            }
          : { edit: false, delete: false },
      })),
    );
  }
}
