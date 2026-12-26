import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthorizationService } from '@nestjs/authorization';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Outbox } from '@nestjs/outbox';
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
import { Actor } from '../actors/actor.entity.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { KeyedTurns } from '../common/keyed-turns.js';
import { likePattern } from '../common/like-pattern.js';
import { newId } from '../common/ids.js';
import {
  likeChange,
  postChange,
  reactionChange,
} from '../federation/federation-outbox.js';
import { GroupPeers } from '../federation/group-peers.js';
import { RelayedWrites } from '../federation/relayed-writes.js';
import { RemoteActors } from '../federation/remote-actors.js';
import { lockGroup } from '../groups/group-lock.js';
import { Group } from '../groups/group.entity.js';
import { RemoteGroupWriting } from '../groups/remote-group-writing.service.js';
import {
  type CommentThere,
  RemoteGroupsService,
} from '../groups/remote-groups.service.js';
import { GroupsService } from '../groups/groups.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import {
  sentStickerOf,
  StickersService,
} from '../stickers/stickers.service.js';
import { POST_MEDIA_KINDS } from '../media/media-options.js';
import { MediaService } from '../media/media.service.js';
import { Persona } from '../personas/persona.entity.js';
import { PersonasService } from '../personas/personas.service.js';
import { type PostAuthor, PostAs } from '../personas/post-as.js';
import type { ActorSummary, WrittenBy } from '../profiles/profile.views.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import { RemotePeopleService } from '../profiles/remote-people.service.js';
import { atLeast, type GroupRole } from '../groups/group-options.js';
import type { Viewer } from '../common/viewer.js';
import type { User } from '../users/user.entity.js';
import { deletePost } from './delete-post.js';
import { lockLivePostOrComment } from './live-post-lock.js';
import { markPublished, markSent } from './published-drafts.js';
import { PostLike } from './post-like.entity.js';
import { PostReaction } from './post-reaction.entity.js';
import { PostMedia } from './post-media.entity.js';
import { NO_REACTIONS, reactionsOfMany, reactorsOf } from './post-reactions.js';
import type {
  CreateCommentInput,
  CreatePostInput,
  PageQuery,
  SharePostInput,
  UpdatePostInput,
} from './post.schemas.js';
import { MAX_COMMENT_LENGTH } from './post-options.js';
import {
  friendIdsSql,
  whereShownElsewhere,
  whereTopLevel,
  whereVisible,
} from './post-visibility.js';
import { Post } from './post.entity.js';
import { PostPolicy, type PostRecord } from './post.policy.js';
import {
  type LikeEvent,
  POST_EVENTS,
  type PostEvent,
  type ReactionEvent,
} from './post.events.js';
import type {
  CommentPage,
  CommentView,
  LikesView,
  PostPage,
  PostView,
  ReactionsView,
  ReactorPage,
  SharedPostView,
} from './post.views.js';
import { renderPlainText } from './render-post.js';
import { type Wall, WallsService } from './walls.service.js';

const postNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'POST_NOT_FOUND',
    'errors.posts.notFound',
  );

const wallNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'WALL_NOT_FOUND',
    'errors.posts.wallNotFound',
  );

/** Of a person on another server, or of nobody: no wall people here write on. */
const asWallError = (error: unknown): unknown =>
  error instanceof AppException && error.errorCode === 'GROUP_NOT_FOUND'
    ? wallNotFound()
    : error;

const NO_LIKES: LikesView = { count: 0, liked: false };

const reactionOnlyOnComments = () =>
  new AppException(
    HttpStatus.BAD_REQUEST,
    'REACTION_ONLY_ON_COMMENTS',
    'errors.posts.reactionOnlyOnComments',
  );

const reactionNotHere = () =>
  new AppException(
    HttpStatus.BAD_REQUEST,
    'REACTION_NOT_HERE',
    'errors.posts.reactionNotHere',
  );

const notShareable = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    'NOT_SHAREABLE',
    'errors.posts.notShareable',
  );

const wallClosed = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    'WALL_CLOSED',
    'errors.posts.wallClosed',
  );

const notAMember = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    'NOT_A_MEMBER',
    'errors.groups.notAMember',
  );

const invalidMedia = () =>
  new AppException(
    HttpStatus.BAD_REQUEST,
    'INVALID_MEDIA',
    'errors.media.invalidMedia',
  );

/** Someone of another server sent what is stored here already, as this. */
export class AlreadyWritten extends Error {}

/** The pending post to publish was taken back, or published already. */
export class PendingPostGone extends Error {}

/** What someone of another server writes with that the app's own input has no word for. */
interface WrittenElsewhere {
  /** The PendingPost this is, which it takes the place of. */
  pendingId?: string;
  /** The copy here (its media id, theirs) of a sticker from a pack on their server. */
  stickerCopy?: string | null;
  /** What their server names it by, so one sent again is stored once (RelayedWrites). */
  draft?: string;
}

@Injectable()
export class PostsService {
  private readonly likesThereInTurn = new KeyedTurns();

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(Post) private readonly posts: Repository<Post>,
    @InjectRepository(PostMedia)
    private readonly postMedia: Repository<PostMedia>,
    @InjectRepository(PostLike) private readonly likes: Repository<PostLike>,
    @InjectRepository(Actor) private readonly actors: Repository<Actor>,
    @InjectRepository(Group) private readonly groupRows: Repository<Group>,
    private readonly stickers: StickersService,
    private readonly media: MediaService,
    private readonly walls: WallsService,
    private readonly groups: GroupsService,
    private readonly remoteGroups: RemoteGroupsService,
    private readonly writing: RemoteGroupWriting,
    private readonly remotePeople: RemotePeopleService,
    private readonly remoteActors: RemoteActors,
    private readonly peers: GroupPeers,
    private readonly profiles: ProfilesService,
    private readonly personas: PersonasService,
    private readonly postAs: PostAs,
    private readonly urls: InstanceUrls,
    private readonly authorization: AuthorizationService,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
    private readonly outbox: Outbox<EntityManager>,
    private readonly relayed: RelayedWrites,
  ) {}

  async createOnWall(
    user: Viewer,
    wallName: string,
    input: CreatePostInput,
    { stickerCopy = null, draft, pendingId }: WrittenElsewhere = {},
  ): Promise<PostView> {
    if (user.id && this.remoteGroups.address(wallName)) {
      if (pendingId && !(await markSent(this.db.manager, pendingId)))
        throw new PendingPostGone();
      const made = await this.createThere(user, wallName, input, {
        videos: pendingId !== undefined,
      });
      if (pendingId) await markPublished(this.db.manager, pendingId);
      return made;
    }
    const wall = await this.openWall(user, wallName);
    const id = newId();
    const author = await this.db.transaction(async (manager) => {
      if (pendingId && !(await markPublished(manager, pendingId)))
        throw new PendingPostGone();
      await this.writtenOnce(manager, user, wall.actor.id, id, draft);
      const author = await this.postAs.resolve(manager, user, wall, input.as, {
        post: true,
      });
      // Only what the group writes is pinned, and only by its moderators
      // and up (a member writing as the group doesn't pin).
      if (input.pinned) {
        if (
          wall.actor.type !== 'group' ||
          author.authorActorId !== wall.actor.id
        ) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            'NOT_PINNABLE',
            'errors.posts.notPinnable',
          );
        }
        const role = await this.groups.roleOf(
          wall.actor.id,
          user.actorId,
          manager,
        );
        if (
          !(await this.authorization.can(
            PostPolicy,
            'pin',
            user,
            {
              ...author,
              wallActorId: wall.actor.id,
              visibility: input.visibility,
            },
            'group',
            role,
          ))
        ) {
          throw new AppException(
            HttpStatus.FORBIDDEN,
            'NOT_PINNABLE',
            'errors.posts.notPinnable',
          );
        }
      }
      await this.stickers.checkSend(manager, user, input.stickerId);
      if (stickerCopy)
        await this.media.claim(manager, user.actorId, [stickerCopy], 'sticker');
      await this.claimMedia(manager, user, input.mediaIds, {
        // Videos come processed: from here with a pending post, or from
        // the person's own server.
        videos: pendingId !== undefined || user.id === null,
      });
      await manager.insert(Post, {
        stickerId: input.stickerId ?? null,
        stickerMediaId: stickerCopy,
        id,
        uri: this.urls.post(id),
        ...author,
        wallActorId: wall.actor.id,
        contentSource: input.content ?? '',
        contentHtml: input.content ? renderPlainText(input.content) : '',
        visibility: input.visibility,
      });
      await this.attachMedia(manager, id, input.mediaIds);
      if (input.pinned) {
        await lockGroup(manager, wall.actor.id);
        await manager.update(
          Group,
          { actorId: wall.actor.id },
          { pinnedPostId: id },
        );
      }
      await this.outbox.add(
        manager,
        postChange({ id, replyToPostId: null }, 'created'),
      );
      return author;
    });
    this.activity.record('post.created', {
      userId: user.id ?? undefined,
      actorId: user.actorId,
      ...asActor(author),
      postId: id,
    });
    if (input.pinned) {
      this.activity.record('post.pinned', {
        userId: user.id ?? undefined,
        actorId: user.actorId,
        groupId: wall.actor.id,
        postId: id,
      });
    }
    this.emit(POST_EVENTS.created, id);
    return this.viewOne(await this.posts.findOneByOrFail({ id }), user);
  }

  /**
   * The name to post under later on the wall `wallName` names (`me`: the
   * user's), if they may post there now; of a group on another server, if
   * that server is there and, with `videos`, takes them. What is thrown
   * otherwise is what posting would throw.
   */
  async writableWall(
    user: Viewer,
    wallName: string,
    { videos }: { videos: boolean },
  ): Promise<string> {
    if (this.remoteGroups.address(wallName)) {
      try {
        await this.writing.takesPosts(user, wallName, { videos });
      } catch (error) {
        throw asWallError(error);
      }
      return wallName;
    }
    return (await this.openWall(user, wallName)).actor.username!;
  }

  /** The wall `wallName` names here, if the user may post on it. */
  private async openWall(user: Viewer, wallName: string): Promise<Wall> {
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
        : wallClosed();
    }
    return wall;
  }

  /** Posts in a group on another server: its server says whether they may. */
  private async createThere(
    user: Viewer,
    wallName: string,
    input: CreatePostInput,
    options: { videos: boolean },
  ): Promise<PostView> {
    let made: Post;
    try {
      made = await this.writing.post(user, wallName, input, options);
    } catch (error) {
      throw asWallError(error);
    }
    this.activity.record('post.created', {
      userId: user.id ?? undefined,
      actorId: user.actorId,
      groupId: made.wallActorId,
      postId: made.id,
    });
    return this.viewOne(made, user);
  }

  /**
   * A wall, newest first, as the viewer may see it. A group's leads its
   * first page with its pinned post, when the viewer may read it, and
   * leaves it out of the rest.
   */
  async wall(
    wallName: string,
    viewer: Viewer | null,
    page: PageQuery,
  ): Promise<PostPage> {
    // A group or a person of another Pletyvo server: what their server
    // shows the viewer, kept here; what is kept here while it is silent.
    const address = this.remotePeople.address(wallName);
    if (address) {
      if (!viewer?.id) throw wallNotFound();
      let actor: Actor;
      try {
        // Either type: the wall is of whoever is known by that name here
        // (a group's or a person's), each read below with its own type.
        actor = await this.remoteActors.find(
          viewer,
          address.name,
          address.host,
          {
            // Someone not known here, on a server that answers neither for
            // groups nor for people: no wall there for people here, and
            // nobody is looked up.
            worthAsking: async () =>
              (await this.peers.status(address.host, 'groupMembers')) !==
                'no' ||
              (await this.peers.status(address.host, 'profiles')) !== 'no',
          },
        );
      } catch (error) {
        if (error instanceof AppException && error.getStatus() === 404)
          throw wallNotFound();
        throw error;
      }
      const found =
        actor.type === 'group'
          ? await this.remoteGroups.wall(viewer, wallName, page)
          : actor.type === 'person'
            ? await this.remotePeople.wall(viewer, wallName, page)
            : null;
      if (!found) throw wallNotFound();
      if (!found.unreachable) {
        return {
          items: await this.views(found.posts, viewer),
          nextCursor: found.nextCursor,
        };
      }
      return this.page(
        whereTopLevel(
          this.posts
            .createQueryBuilder('post')
            .where('post.wallActorId = :wall', { wall: actor.id }),
          'post',
        ),
        viewer,
        page,
      );
    }
    const { actor } = await this.walls.byName(wallName, viewer);
    const query = this.posts
      .createQueryBuilder('post')
      .where('post.wallActorId = :wall', { wall: actor.id });
    const pinnedId =
      actor.type === 'group'
        ? ((await this.groups.findSettings(actor.id))?.pinnedPostId ?? null)
        : null;
    if (pinnedId) query.andWhere('post.id <> :pinned', { pinned: pinnedId });
    const rest = await this.page(whereTopLevel(query, 'post'), viewer, page);
    if (!pinnedId || page.cursor) return rest;
    const pinned = await whereShownElsewhere(
      whereVisible(
        this.posts.createQueryBuilder('post').where('post.id = :id', {
          id: pinnedId,
        }),
        'post',
        viewer?.actorId ?? null,
      ),
      'post',
      viewer,
    ).getOne();
    if (!pinned) return rest;
    return {
      ...rest,
      items: [await this.viewOne(pinned, viewer), ...rest.items],
    };
  }

  /**
   * Pins a post written as the group to the top of its wall, in place of
   * the one pinned before, or unpins it: the group's moderators and up.
   */
  async pin(user: Viewer, id: string, pinned: boolean): Promise<PostView> {
    const { post, wall } = await this.visible(id, user);
    if (await this.remoteGroups.onRemoteWall(post)) {
      await this.writing.pin(user, post, pinned);
      this.activity.record(pinned ? 'post.pinned' : 'post.unpinned', {
        userId: user.id ?? undefined,
        actorId: user.actorId,
        groupId: post.wallActorId,
        postId: post.id,
      });
      return this.viewOne(post, user);
    }
    if (
      !(await this.authorization.can(
        PostPolicy,
        'pin',
        user,
        post,
        wall.actor.type === 'group' ? 'group' : 'person',
        wall.role,
      ))
    ) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'NOT_PINNABLE',
        'errors.posts.notPinnable',
      );
    }
    const changed = await this.db.transaction(async (manager) => {
      await lockGroup(manager, post.wallActorId);
      // The role as it is now: a demotion that came first holds.
      const role = await this.groups.roleOf(
        post.wallActorId,
        user.actorId,
        manager,
      );
      if (
        !(await this.authorization.can(
          PostPolicy,
          'pin',
          user,
          post,
          'group',
          role,
        ))
      ) {
        throw new AppException(
          HttpStatus.FORBIDDEN,
          'NOT_PINNABLE',
          'errors.posts.notPinnable',
        );
      }
      if (pinned) {
        // Deleted since it was read: there's nothing to pin.
        if (!(await lockLivePostOrComment(manager, post))) throw postNotFound();
        const { affected } = await manager
          .createQueryBuilder()
          .update(Group)
          .set({ pinnedPostId: post.id })
          .where('actorId = :group', { group: post.wallActorId })
          .andWhere('pinnedPostId IS DISTINCT FROM :post', { post: post.id })
          .execute();
        return !!affected;
      }
      const { affected } = await manager.update(
        Group,
        { actorId: post.wallActorId, pinnedPostId: post.id },
        { pinnedPostId: null },
      );
      return !!affected;
    });
    if (changed) {
      this.activity.record(pinned ? 'post.pinned' : 'post.unpinned', {
        userId: user.id ?? undefined,
        actorId: user.actorId,
        groupId: post.wallActorId,
        postId: post.id,
      });
    }
    return this.viewOne(post, user);
  }

  /**
   * The signed-in user's feed: their own wall, all of it, and the walls of
   * their friends and of the groups they're an active member of, less the
   * posts meant to stay on those walls (wall_only). Of the rest, only what
   * the user may read on those walls (`whereVisible()`, through `page()`):
   * from a friend's wall, `followers` posts the friend wrote there, not
   * what others wrote there for the friend alone.
   */
  async feed(user: User, page: PageQuery): Promise<PostPage> {
    // The walls go in as their ids, not as subqueries: planned with them,
    // a feed of a few walls reads those walls' posts by index, where a
    // subquery's guess walked every post, newest first, to fill a page.
    const walls = await this.feedWalls(user.actorId);
    const query = this.posts
      .createQueryBuilder('post')
      .where(
        new Brackets((feed) =>
          feed
            .where('post.wallActorId = :me')
            .orWhere(
              new Brackets((others) =>
                others
                  .where('post.wallActorId = ANY(:walls)')
                  .andWhere(`post.visibility <> 'wall_only'`),
              ),
            ),
        ),
        { me: user.actorId, walls },
      );
    return this.page(whereTopLevel(query, 'post'), user, page);
  }

  /** The walls of the actor's friends and of the groups they're an active member of. */
  private async feedWalls(actorId: string): Promise<string[]> {
    const rows: { id: string }[] = await this.db.query(
      `SELECT "group_actor_id" AS id FROM "group_members"
        WHERE "member_actor_id" = $1 AND "status" = 'active'
       UNION
       ${friendIdsSql('viewer', 'feed_friend').replaceAll(':viewer', '$1')}`,
      [actorId],
    );
    return rows.map((row) => row.id);
  }

  /**
   * Comments on a post the user may read: on its wall, with its visibility,
   * so whoever reads the post reads them. A comment has no comments.
   */
  async createComment(
    user: Viewer,
    postId: string,
    input: CreateCommentInput,
    { stickerCopy = null, draft }: WrittenElsewhere = {},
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
    // On a group of another server: written there, and kept here as it
    // answers; words only for an older server.
    if (await this.remoteGroups.onRemoteWall(post)) {
      const record = (commentId: string) =>
        this.activity.record('comment.created', {
          userId: user.id ?? undefined,
          actorId: user.actorId,
          postId: post.id,
          commentId,
        });
      if (await this.writing.takesAllOn(post)) {
        const made = await this.writing.comment(user, post, input);
        record(made.comment.id);
        const [view] = await this.commentViews([made.comment], user);
        return asThere(view, made);
      }
      if (
        !input.content ||
        input.mediaIds.length > 0 ||
        input.replyTo ||
        input.as ||
        input.stickerId
      )
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'CONTENT_REQUIRED',
          'errors.posts.contentRequired',
        );
      const made = await this.remoteGroups.comment(user, post, input.content);
      record(made.id);
      const [view] = await this.commentViews([made], user);
      return asThere(view);
    }
    const id = newId();
    const author = await this.db.transaction(async (manager) => {
      await this.writtenOnce(manager, user, post.wallActorId, id, draft);
      // The persona first, as its deletion takes it first, then the post.
      const author = await this.postAs.resolve(manager, user, wall, input.as);
      await this.stickers.checkSend(manager, user, input.stickerId);
      if (stickerCopy)
        await this.media.claim(manager, user.actorId, [stickerCopy], 'sticker');
      await lockLivePost(manager, post.id);
      if (input.replyTo)
        await this.lockAnswered(manager, user, post.id, input.replyTo);
      await this.claimMedia(manager, user, input.mediaIds);
      await manager.insert(Post, {
        stickerId: input.stickerId ?? null,
        stickerMediaId: stickerCopy,
        id,
        uri: this.urls.post(id),
        ...author,
        wallActorId: post.wallActorId,
        contentSource: input.content ?? '',
        contentHtml: input.content ? renderPlainText(input.content) : '',
        visibility: post.visibility,
        replyToPostId: post.id,
        replyToCommentId: input.replyTo ?? null,
      });
      await this.attachMedia(manager, id, input.mediaIds);
      await this.outbox.add(
        manager,
        postChange({ id, replyToPostId: post.id }, 'created'),
      );
      return author;
    });
    this.activity.record('comment.created', {
      userId: user.id ?? undefined,
      actorId: user.actorId,
      ...asActor(author),
      postId: post.id,
      commentId: id,
    });
    this.emit(POST_EVENTS.commented, id);
    const [view] = await this.commentViews(
      [await this.posts.findOneByOrFail({ id })],
      user,
    );
    return view;
  }

  /**
   * Holds the comment being answered as live, as its post is held; a 404
   * when it is gone, under another post, or not shown to the viewer.
   */
  private async lockAnswered(
    manager: EntityManager,
    viewer: Viewer,
    postId: string,
    id: string,
  ): Promise<void> {
    const query = manager
      .createQueryBuilder(Post, 'answered')
      .select('answered.id')
      .where('answered.id = :id', { id })
      .andWhere('answered.replyToPostId = :postId', { postId })
      .andWhere('answered.deletedAt IS NULL')
      .setLock('pessimistic_read');
    whereShownElsewhere(query, 'answered', viewer);
    if (!(await query.getOne())) throw postNotFound();
  }

  /** One comment, if the viewer may read its post. */
  async getComment(id: string, viewer: Viewer): Promise<CommentView> {
    const { post } = await this.visible(id, viewer, { ownComment: true });
    if (!post.replyToPostId) throw postNotFound();
    const [view] = await this.commentViews([post], viewer);
    return view;
  }

  /** A post's comments, newest first, if the viewer may read the post. */
  async comments(
    postId: string,
    viewer: Viewer | null,
    { cursor, limit }: PageQuery,
  ): Promise<CommentPage> {
    const { post } = await this.visible(postId, viewer);
    if (post.replyToPostId) throw postNotFound();
    // On a group of another server, or a person's whose server answers
    // for its people: everyone's, as its server shows them.
    const found =
      viewer &&
      (await this.remoteGroups.comments(viewer, post, { cursor, limit }));
    if (found) {
      const views = await this.commentViews(found.comments, viewer);
      return {
        items: views.map((view) => ({
          ...(found.there ? asThere(view, found.there.get(view.id)) : view),
          likes: found.likes.get(view.id) ?? view.likes,
          reactions: found.reactions.get(view.id) ?? view.reactions,
        })),
        nextCursor: found.nextCursor,
      };
    }
    const query = this.posts
      .createQueryBuilder('comment')
      .where('comment.replyToPostId = :post', { post: post.id })
      .andWhere('comment.deletedAt IS NULL');
    whereShownElsewhere(query, 'comment', viewer);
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

  /**
   * The user likes a post or a comment they can read; liking it twice is
   * liking it once. Answers with its likes as they are now.
   */
  async like(user: Viewer, id: string): Promise<LikesView> {
    const { post } = await this.visible(id, user);
    // On a group of another server: liked there, and kept here only to
    // tell its author (`tellLikeThere()`).
    if (await this.remoteGroups.onRemoteWall(post))
      return this.likeThere(user, post, 'liked');
    const uri = await this.likeUri(post, user);
    // Deleted since it was read (or its post was), it's a 404: a like
    // stored now would outlive the deletion that cleared its likes.
    const added = await this.db.transaction(async (manager) => {
      if (!(await lockLivePostOrComment(manager, post))) throw postNotFound();
      const { raw } = await manager
        .createQueryBuilder()
        .insert()
        .into(PostLike)
        .values({ postId: post.id, actorId: user.actorId, uri })
        .orIgnore()
        .returning('uri')
        .execute();
      const [row] = raw as { uri: string | null }[];
      if (row?.uri)
        await this.outbox.add(
          manager,
          likeChange('liked', {
            postId: post.id,
            actorId: user.actorId,
            uri: row.uri,
          }),
        );
      return row;
    });
    if (added) this.recordLike(post, 'liked', user, added.uri);
    return this.likesAfter(user, post);
  }

  /**
   * Takes the user's like back; nothing to take back is fine too. It goes
   * even from what they may no longer read (they left its group, or its
   * author unfriended them), but only who may read it learns its likes:
   * anyone else gets the 404 a post that isn't there gets.
   */
  async unlike(user: Viewer, id: string): Promise<LikesView> {
    const kept = await this.posts.findOneBy({ id, deletedAt: IsNull() });
    if (kept && (await this.remoteGroups.onRemoteWall(kept))) {
      // Taken back there first, as one here is below, whether or not the
      // post is still for them; its likes only for who may read it.
      const likes = await this.likeThere(user, kept, 'unliked');
      await this.visible(id, user);
      return likes;
    }
    // The Like's id, for the Undo that takes it back on another server.
    const removed = await this.db.transaction(async (manager) => {
      const { raw } = await manager
        .createQueryBuilder()
        .delete()
        .from(PostLike)
        .where({ postId: id, actorId: user.actorId })
        .returning('uri')
        .execute();
      const [row] = raw as { uri: string | null }[];
      if (row?.uri)
        await this.outbox.add(
          manager,
          likeChange('unliked', {
            postId: id,
            actorId: user.actorId,
            uri: row.uri,
          }),
        );
      return row;
    });
    if (removed) {
      const liked = await this.posts.findOneBy({ id });
      if (liked) this.recordLike(liked, 'unliked', user, removed.uri);
    }
    const { post } = await this.visible(id, user);
    return this.likesAfter(user, post);
  }

  /**
   * A post's or comment's likes as the user sees them now that they liked
   * it or took it back, as a reload shows them: on the wall of a person of
   * another server, as counted there with their own like (`views()`,
   * `comments()`); otherwise, or while that server doesn't say, here.
   */
  private async likesAfter(user: Viewer, post: Post): Promise<LikesView> {
    return (
      (await this.remoteGroups.likesThere(user, post)) ??
      this.likesOf(post.id, user)
    );
  }

  /**
   * The user reacts to a comment they can read with one emoji; another
   * emoji replaces theirs, the same one again changes nothing. Answers
   * with its reactions as they are now. Not on a post (only comments take
   * reactions), nor on a comment of a group of an older server, which
   * takes none from here.
   */
  async react(user: Viewer, id: string, emoji: string): Promise<ReactionsView> {
    const { post } = await this.visible(id, user);
    if (post.replyToPostId === null) throw reactionOnlyOnComments();
    if (await this.remoteGroups.onRemoteWall(post))
      return this.reactThere(user, post, emoji);
    const uri = await this.reactionUri(post, user);
    const changed = await this.db.transaction(async (manager) => {
      // Deleted since it was read (or its post was), it's a 404: a
      // reaction stored now would outlive the deletion that cleared them.
      if (!(await lockLivePostOrComment(manager, post))) throw postNotFound();
      await lockReaction(manager, user.actorId, post.id);
      const old = await manager.findOneBy(PostReaction, {
        postId: post.id,
        actorId: user.actorId,
      });
      if (old?.emoji === emoji) return null;
      await manager.query(
        `INSERT INTO post_reactions (post_id, actor_id, emoji, uri, created_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (post_id, actor_id) DO UPDATE SET
           emoji = EXCLUDED.emoji, uri = EXCLUDED.uri, created_at = EXCLUDED.created_at`,
        [post.id, user.actorId, emoji, uri],
      );
      const event: ReactionEvent = {
        postId: post.id,
        actorId: user.actorId,
        emoji,
        uri,
        replacedUri: old?.uri ?? null,
      };
      if (uri)
        await this.outbox.add(
          manager,
          reactionChange('reacted', { ...event, uri }),
        );
      return event;
    });
    if (changed) this.recordReaction(post, 'reacted', user, changed);
    return this.reactionsAfter(user, post);
  }

  /**
   * Takes the user's reaction to a comment back; nothing to take back is
   * fine too. As with likes, it goes even from a comment they may no
   * longer read, but only who may read it learns its reactions.
   */
  async unreact(user: Viewer, id: string): Promise<ReactionsView> {
    const kept = await this.posts.findOneBy({ id, deletedAt: IsNull() });
    if (kept?.replyToPostId && (await this.remoteGroups.onRemoteWall(kept))) {
      const reactions = await this.reactThere(user, kept, null);
      await this.visible(id, user);
      return reactions;
    }
    const removed = await this.db.transaction(async (manager) => {
      await lockReaction(manager, user.actorId, id);
      const { raw } = await manager
        .createQueryBuilder()
        .delete()
        .from(PostReaction)
        .where({ postId: id, actorId: user.actorId })
        .returning(['emoji', 'uri'])
        .execute();
      const [row] = raw as { emoji: string; uri: string | null }[];
      if (!row) return null;
      const event: ReactionEvent = {
        postId: id,
        actorId: user.actorId,
        emoji: row.emoji,
        uri: row.uri,
      };
      if (row.uri)
        await this.outbox.add(
          manager,
          reactionChange('unreacted', { ...event, uri: row.uri }),
        );
      return event;
    });
    if (removed) {
      const comment = await this.posts.findOneBy({ id });
      if (comment) this.recordReaction(comment, 'unreacted', user, removed);
    }
    const { post } = await this.visible(id, user);
    if (post.replyToPostId === null) throw reactionOnlyOnComments();
    return this.reactionsAfter(user, post);
  }

  /**
   * Reacts to a comment in a group of another server, there and here, or
   * takes the reaction back (no emoji): as `likeThere()`. Kept here too, it
   * tells its author when they are here, and shows among who reacted; the
   * group's server counts.
   */
  private reactThere(
    user: Viewer,
    comment: Post,
    emoji: string | null,
  ): Promise<ReactionsView> {
    const key = { postId: comment.id, actorId: user.actorId };
    return this.likesThereInTurn.run(
      `${user.actorId} ${comment.id}`,
      async () => {
        if (!(await this.writing.takesAllOn(comment))) throw reactionNotHere();
        const before = await this.db.manager.findOneBy(PostReaction, key);
        if (!emoji && before) {
          await this.db.manager.delete(PostReaction, key);
          this.events.emit(POST_EVENTS.unreacted, {
            ...key,
            emoji: before.emoji,
            uri: null,
          } satisfies ReactionEvent);
        }
        const reactions = await this.writing.react(user, comment, emoji);
        this.activity.record(emoji ? 'comment.reacted' : 'comment.unreacted', {
          userId: user.id ?? undefined,
          actorId: user.actorId,
          postId: comment.replyToPostId ?? undefined,
          commentId: comment.id,
        });
        if (!emoji || before?.emoji === emoji) return reactions;
        const stored = await this.db.transaction(async (manager) => {
          if (!(await lockLivePostOrComment(manager, comment))) return false;
          await manager.upsert(
            PostReaction,
            { ...key, emoji, uri: null, createdAt: () => 'now()' },
            ['postId', 'actorId'],
          );
          return true;
        });
        if (stored)
          this.events.emit(POST_EVENTS.reacted, {
            ...key,
            emoji,
            uri: null,
          } satisfies ReactionEvent);
        return reactions;
      },
    );
  }

  /** As `likesAfter()`, for a comment's reactions. */
  private async reactionsAfter(
    user: Viewer,
    comment: Post,
  ): Promise<ReactionsView> {
    const there = await this.remoteGroups.reactionsThere(user, comment);
    if (there && there !== 'silent') return there;
    const here = await this.reactionsOf(comment.id, user);
    return there ? { ...here, partial: true } : here;
  }

  /** Who reacted to a comment the viewer can read, and with what: the newest first. */
  async reactors(
    viewer: Viewer | null,
    id: string,
    { cursor, limit }: PageQuery,
  ): Promise<ReactorPage> {
    const { post } = await this.visible(id, viewer);
    // On another server's wall: as that server says, like the counts.
    const there =
      viewer &&
      post.replyToPostId &&
      (await this.remoteGroups.reactorsThere(viewer, post, { cursor, limit }));
    if (there) return there;
    const rows = await reactorsOf(this.db.manager, post.id, {
      cursor,
      limit: limit + 1,
      shownElsewhere: viewer?.id === null,
    });
    const page = rows.slice(0, limit);
    const actors = await this.profiles.summaries(
      page.map((row) => row.actorId),
    );
    return {
      items: page.flatMap((row) => {
        const actor = actors.get(row.actorId);
        return actor ? [{ actor, emoji: row.emoji }] : [];
      }),
      nextCursor: rows.length > limit ? page[page.length - 1].actorId : null,
    };
  }

  /**
   * Shares a public post on the user's own wall, as a post of their own
   * with their words above it, or none. Sharing a share shares its original
   * when the user may read that; when it's gone, or hidden from the user,
   * there's nothing to share (the share's own words aren't shared on). A
   * share is shared on only if it is public itself, as any post.
   */
  async share(
    user: User,
    id: string,
    input: SharePostInput,
  ): Promise<PostView> {
    const { post } = await this.visible(id, user);
    if (!(await this.authorization.can(PostPolicy, 'share', user, post))) {
      throw notShareable();
    }
    const original = post.sharedPostId
      ? (await this.sharedPosts([post], user)).get(post.sharedPostId)
      : post;
    if (
      !original ||
      !(await this.authorization.can(PostPolicy, 'share', user, original))
    ) {
      throw notShareable();
    }
    const wall = await this.walls.byName('me', user);
    if (
      !(await this.authorization.can(
        PostPolicy,
        'writeOnWall',
        user,
        wall.rules,
      ))
    ) {
      throw wallClosed();
    }
    const shareId = newId();
    await this.db.transaction(async (manager) => {
      await manager.insert(Post, {
        id: shareId,
        uri: this.urls.post(shareId),
        authorActorId: user.actorId,
        wallActorId: user.actorId,
        contentSource: input.content ?? '',
        contentHtml: input.content ? renderPlainText(input.content) : '',
        visibility: input.visibility,
        sharedPostId: original.id,
      });
      await this.outbox.add(
        manager,
        postChange({ id: shareId, replyToPostId: null }, 'created'),
      );
    });
    this.activity.record('post.shared', {
      userId: user.id,
      actorId: user.actorId,
      postId: shareId,
    });
    this.emit(POST_EVENTS.created, shareId);
    this.emit(POST_EVENTS.shared, shareId);
    return this.viewOne(
      await this.posts.findOneByOrFail({ id: shareId }),
      user,
    );
  }

  async get(id: string, viewer: Viewer | null): Promise<PostView> {
    const { post } = await this.visible(id, viewer);
    return this.viewOne(post, viewer);
  }

  /**
   * Those of the posts `ids` the viewer may read, as `get()` shows them (their
   * likes, comments and what the viewer may do), in a few queries however many there are:
   * the posts the viewer may read (`whereVisible()`, as PostPolicy.view
   * reads one) on walls they may see (`WallsService.visibleOf()`, as
   * `visible()` finds each).
   */
  async statesOf(
    viewer: Viewer,
    ids: string[],
  ): Promise<Map<string, PostView>> {
    if (ids.length === 0) return new Map();
    const query = this.posts
      .createQueryBuilder('post')
      .where('post.id IN (:...ids)', { ids })
      .andWhere('post.replyToPostId IS NULL');
    whereVisible(query, 'post', viewer.actorId);
    whereShownElsewhere(query, 'post', viewer);
    const rows = await query.getMany();
    const walls = await this.walls.visibleOf(
      rows.map((row) => row.wallActorId),
      viewer,
    );
    const readable = rows.filter((row) => walls.has(row.wallActorId));
    const views = await this.views(readable, viewer);
    return new Map(views.map((view) => [view.id, view]));
  }

  /**
   * Posts whose text has `text` in it, case ignored, newest first: those
   * the viewer may read, on any wall. Comments are read under their post,
   * and wall_only posts stay on their wall, so neither is found here; nor
   * are posts of a group hidden from search, but by its active members.
   */
  search(viewer: User, text: string, page: PageQuery): Promise<PostPage> {
    const query = this.posts
      .createQueryBuilder('post')
      .where('post.contentSource ILIKE :pattern', {
        pattern: likePattern(text),
      })
      .andWhere(`post.visibility <> 'wall_only'`)
      .andWhere(
        `NOT EXISTS (SELECT 1 FROM "groups" "search_hidden"
          WHERE "search_hidden"."actor_id" = post.wallActorId
            AND "search_hidden"."hidden_from_search"
            AND NOT EXISTS (SELECT 1 FROM "group_members" "search_member"
              WHERE "search_member"."group_actor_id" = "search_hidden"."actor_id"
                AND "search_member"."member_actor_id" = :searcher
                AND "search_member"."status" = 'active'))`,
        { searcher: viewer.actorId },
      )
      // A group of another server: its posts, kept here for its members
      // here, are found by them alone, whether it hides itself or not.
      .andWhere(
        `NOT EXISTS (SELECT 1 FROM "actors" "search_remote_group"
          WHERE "search_remote_group"."id" = post.wallActorId
            AND "search_remote_group"."type" = 'group'
            AND "search_remote_group"."domain" IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM "group_members" "search_remote_member"
              WHERE "search_remote_member"."group_actor_id" = "search_remote_group"."id"
                AND "search_remote_member"."member_actor_id" = :searcher
                AND "search_remote_member"."status" = 'active'))`,
      );
    return this.page(whereTopLevel(query, 'post'), viewer, page);
  }

  async update(
    user: Viewer,
    id: string,
    input: UpdatePostInput,
  ): Promise<PostView> {
    const { post, wall } = await this.visible(id, user);
    // On a group of another server: its server says whether they may.
    const there = await this.remoteGroups.onRemoteWall(post);
    if (!there)
      await this.authorization.authorize(
        PostPolicy,
        'edit',
        user,
        await this.asRecord(post),
        wall.role,
      );
    const content = input.content ?? '';
    // A share may be left without words, as it may be shared, and so may
    // what has pictures; anything else has nothing to show without them.
    if (
      !content &&
      !sentStickerOf(post) &&
      !post.sharedPostId &&
      !(await this.postMedia.existsBy({ postId: post.id }))
    ) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'CONTENT_REQUIRED',
        'errors.posts.contentRequired',
      );
    }
    // Code points, as the create schema and the form count them.
    if (post.replyToPostId && Array.from(content).length > MAX_COMMENT_LENGTH) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'COMMENT_TOO_LONG',
        'errors.posts.commentTooLong',
        { max: MAX_COMMENT_LENGTH },
      );
    }
    if (there) {
      await this.writing.edit(user, post, content);
      this.recordThere(post, 'edited', user);
      return this.viewOne(await this.posts.findOneByOrFail({ id }), user);
    }
    const changes = {
      contentSource: content,
      contentHtml: content ? renderPlainText(content) : '',
    };
    // Only a live post changes: deleted since it was read, it's a 404, and
    // what the edit wrote is the answer, whatever happens to the row next.
    // A comment changes only while its post is live too.
    const { affected, raw } = await this.db.transaction(async (manager) => {
      await this.reauthorize(manager, 'edit', user, post);
      if (post.replyToPostId) {
        await lockLivePost(manager, post.replyToPostId);
      }
      const updated = await manager
        .createQueryBuilder()
        .update(Post)
        .set({ ...changes, editedAt: () => 'now()' })
        .where({ id, deletedAt: IsNull() })
        .returning('edited_at')
        .execute();
      if (updated.affected)
        await this.outbox.add(manager, postChange(post, 'edited'));
      return updated;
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
  async remove(user: Viewer, id: string): Promise<void> {
    // Its author may always delete a comment, even one under a post they
    // can no longer read (they left the group).
    const { post, wall } = await this.visible(id, user, { ownComment: true });
    const there = await this.remoteGroups.onRemoteWall(post);
    // On a group of another server: its server says whether they may.
    if (there && (await this.writing.takesAllOn(post))) {
      await this.writing.remove(user, post);
      this.recordThere(post, 'deleted', user);
      return;
    }
    await this.authorization.authorize(
      PostPolicy,
      'delete',
      user,
      await this.asRecord(post),
      wall.role,
    );
    // A comment on a group of an older server: deleted there, then here.
    if (post.replyToPostId && there) {
      await this.remoteGroups.deleteComment(user, post);
      this.recordThere(post, 'deleted', user);
      return;
    }
    // Of concurrent deletions, one empties the row; the others find nothing.
    const deleted = await this.db.transaction(async (manager) => {
      await this.reauthorize(manager, 'delete', user, post);
      if (!(await deletePost(manager, post))) return false;
      await this.outbox.add(manager, postChange(post, 'deleted'));
      return true;
    });
    if (!deleted) throw postNotFound();
    this.record(post, 'deleted', user);
  }

  /**
   * Logs an edit or deletion, of a post or a comment, and passes it on to
   * its listeners. Federation sends it to other servers from the outbox,
   * where the transaction that made it recorded it (`postChange()`).
   */
  private record(post: Post, change: 'edited' | 'deleted', user: Viewer): void {
    this.outbox.notify();
    this.recordThere(post, change, user);
  }

  /** As `record()`, for what was changed on another server: nothing goes from here. */
  private recordThere(
    post: Post,
    change: 'edited' | 'deleted',
    user: Viewer,
  ): void {
    const ids = { userId: user.id ?? undefined, actorId: user.actorId };
    if (post.replyToPostId) {
      this.activity.record(`comment.${change}`, {
        ...ids,
        postId: post.replyToPostId,
        commentId: post.id,
      });
      this.emit(
        change === 'edited'
          ? POST_EVENTS.commentEdited
          : POST_EVENTS.commentDeleted,
        post.id,
      );
      return;
    }
    this.activity.record(`post.${change}`, { ...ids, postId: post.id });
    this.emit(POST_EVENTS[change], post.id);
  }

  /**
   * Likes a post or comment on a group of another server, or takes it
   * back, there and here (`tellLikeThere()`): one at a time for each person
   * and post, so what is kept here is what was last done there.
   */
  private likeThere(
    user: Viewer,
    post: Post,
    change: 'liked' | 'unliked',
  ): Promise<LikesView> {
    return this.likesThereInTurn.run(`${user.actorId} ${post.id}`, async () => {
      // Told no more first: that server may take it back and its answer be
      // lost, or be that its likes aren't for them any more (they left).
      if (change === 'unliked') await this.tellLikeThere(post, change, user);
      const likes = await this.remoteGroups.like(
        user,
        post,
        change === 'liked',
      );
      if (change === 'liked') await this.tellLikeThere(post, change, user);
      this.recordLikeThere(post, change, user);
      return likes;
    });
  }

  /**
   * Someone here liked a comment of someone here (or took it back) in a
   * group of another server, which tells nobody here of it: the like is
   * kept here too, for its author's notification. The group's server counts
   * its likes; those kept here show only while it doesn't say.
   */
  private async tellLikeThere(
    post: Post,
    change: 'liked' | 'unliked',
    user: Viewer,
  ): Promise<void> {
    const key = { postId: post.id, actorId: user.actorId };
    if (change === 'unliked') {
      const { affected } = await this.likes.delete(key);
      if (affected)
        this.events.emit(POST_EVENTS.unliked, key satisfies LikeEvent);
      return;
    }
    const byLocal = await this.actors.existsBy({
      id: post.authorActorId,
      domain: IsNull(),
    });
    if (!byLocal) return;
    const added = await this.db.transaction(async (manager) => {
      if (!(await lockLivePostOrComment(manager, post))) return false;
      const { raw } = await manager
        .createQueryBuilder()
        .insert()
        .into(PostLike)
        .values({ ...key, uri: null })
        .orIgnore()
        .returning('post_id')
        .execute();
      return (raw as unknown[]).length > 0;
    });
    if (added) this.events.emit(POST_EVENTS.liked, key satisfies LikeEvent);
  }

  /**
   * A like given or taken back on a group of another server: logged as one
   * here is; nothing goes from here (it was done there).
   */
  private recordLikeThere(
    post: Post,
    change: 'liked' | 'unliked',
    user: Viewer,
  ): void {
    const ids = { userId: user.id ?? undefined, actorId: user.actorId };
    if (post.replyToPostId) {
      this.activity.record(`comment.${change}`, {
        ...ids,
        postId: post.replyToPostId,
        commentId: post.id,
      });
    } else {
      this.activity.record(`post.${change}`, { ...ids, postId: post.id });
    }
  }

  private recordLike(
    post: Post,
    change: 'liked' | 'unliked',
    user: Viewer,
    uri: string | null,
  ) {
    // Sent to the server of what was liked from the outbox, when it is on
    // another one (`likeChange()`).
    this.outbox.notify();
    const ids = { userId: user.id ?? undefined, actorId: user.actorId };
    if (post.replyToPostId) {
      this.activity.record(`comment.${change}`, {
        ...ids,
        postId: post.replyToPostId,
        commentId: post.id,
      });
    } else {
      this.activity.record(`post.${change}`, { ...ids, postId: post.id });
    }
    this.events.emit(POST_EVENTS[change], {
      postId: post.id,
      actorId: user.actorId,
      uri,
    } satisfies LikeEvent);
  }

  /** A reaction given, changed or taken back: logged (never its emoji), and told. */
  private recordReaction(
    comment: Post,
    change: 'reacted' | 'unreacted',
    user: Viewer,
    event: ReactionEvent,
  ): void {
    // Sent to the comment's server from the outbox (`reactionChange()`).
    this.outbox.notify();
    this.activity.record(`comment.${change}`, {
      userId: user.id ?? undefined,
      actorId: user.actorId,
      postId: comment.replyToPostId ?? undefined,
      commentId: comment.id,
    });
    this.events.emit(POST_EVENTS[change], event);
  }

  /**
   * The id of the EmojiReact that tells the server of the comment's author,
   * on another server, of the user's reaction; null for one written here.
   * A new one for each emoji given, as `likeUri()` makes for likes.
   */
  private async reactionUri(post: Post, user: Viewer): Promise<string | null> {
    const actors = await this.actors.findBy({
      id: In([post.authorActorId, user.actorId]),
    });
    const author = actors.find((actor) => actor.id === post.authorActorId);
    const reactor = actors.find((actor) => actor.id === user.actorId);
    if (!author || author.domain === null || !reactor?.username) return null;
    if (reactor.domain !== null) return null;
    return this.urls.reactionActivity(reactor.username, newId());
  }

  /**
   * The id of the Like that tells the server of the post or comment's
   * author, on another server, of the user's like (LikeFederation); null
   * for one written here. A new one for each like: an Undo there takes its
   * Like back for good, so a like given again is a new Like.
   */
  private async likeUri(post: Post, user: Viewer): Promise<string | null> {
    const actors = await this.actors.findBy({
      id: In([post.authorActorId, user.actorId]),
    });
    const author = actors.find((actor) => actor.id === post.authorActorId);
    const liker = actors.find((actor) => actor.id === user.actorId);
    // A person of another server likes through their own server: no Like
    // goes out from here in their name (nor in a namesake's here).
    if (!author || author.domain === null || !liker?.username) return null;
    if (liker.domain !== null) return null;
    return this.urls.likeActivity(liker.username, newId());
  }

  /**
   * After the change is committed: the outbox hands what the transaction
   * recorded to federation at once (`postChange()`); listeners run on their
   * own (notifications).
   */
  private emit(event: string, postId: string): void {
    this.outbox.notify();
    this.events.emit(event, { postId } satisfies PostEvent);
  }

  /**
   * A post the viewer may read, on a wall they may see; a 404 otherwise. A
   * comment goes with its post: once that's deleted, so are its comments.
   */
  private async visible(
    id: string,
    viewer: Viewer | null,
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
      viewer !== null &&
      (post.authorActorId === viewer.actorId ||
        post.postedByActorId === viewer.actorId);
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
    // For someone of another server, nothing hidden from them of what
    // people here wrote (`whereShownElsewhere()`), but their own comment,
    // which they may still delete.
    if (
      viewer?.id === null &&
      !own &&
      !(await this.shownElsewhere([post.id, parent.id], viewer))
    )
      throw postNotFound();
    return { post, wall };
  }

  /** Whether all the posts `ids` are shown to `viewer`, of another server (`whereShownElsewhere()`). */
  private async shownElsewhere(
    ids: string[],
    viewer: Viewer,
  ): Promise<boolean> {
    const unique = [...new Set(ids)];
    const shown = await whereShownElsewhere(
      this.posts
        .createQueryBuilder('post')
        .where('post.id IN (:...ids)', { ids: unique }),
      'post',
      viewer,
    ).getCount();
    return shown === unique.length;
  }

  private async page(
    query: SelectQueryBuilder<Post>,
    viewer: Viewer | null,
    { cursor, limit }: PageQuery,
  ): Promise<PostPage> {
    whereVisible(query, 'post', viewer?.actorId ?? null);
    whereShownElsewhere(query, 'post', viewer);
    // A banned person's wall is hidden, and so are its posts in feeds and
    // search; what they wrote on other walls stays there, under the
    // banned picture.
    query.andWhere(
      `NOT EXISTS (SELECT 1 FROM users banned
        WHERE banned.actor_id = post.wallActorId AND banned.disabled_at IS NOT NULL)`,
    );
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

  /**
   * The user's `post_image` uploads for a post or a comment (and, with
   * `videos`, their videos), claimed in its transaction. A photo in an album is in no post: an album taking one of
   * these claims it exclusively (AlbumsService.addPhotos), so this waited
   * for it, and its row is seen here.
   */
  private async claimMedia(
    manager: EntityManager,
    user: Viewer,
    mediaIds: string[],
    { videos = false }: { videos?: boolean } = {},
  ): Promise<void> {
    await this.media.claim(
      manager,
      user.actorId,
      mediaIds,
      videos ? POST_MEDIA_KINDS : 'post_image',
    );
    if (mediaIds.length === 0) return;
    const inAlbums = await manager.query<unknown[]>(
      'SELECT 1 FROM "album_photos" WHERE "media_id" = ANY($1) LIMIT 1',
      [mediaIds],
    );
    if (inAlbums.length > 0) throw invalidMedia();
  }

  /** Within the transaction that stores `draft` as the post `id`: throws AlreadyWritten when it is stored. */
  private async writtenOnce(
    manager: EntityManager,
    user: Viewer,
    groupActorId: string,
    id: string,
    draftId: string | undefined,
  ): Promise<void> {
    if (!draftId) return;
    const draft = { actorId: user.actorId, groupActorId, draftId };
    if (!(await this.relayed.claim(manager, draft, this.urls.post(id))))
      throw new AlreadyWritten();
  }

  /** Pictures claimed with `claimMedia()`, in the order given. */
  private async attachMedia(
    manager: EntityManager,
    postId: string,
    mediaIds: string[],
  ): Promise<void> {
    if (mediaIds.length === 0) return;
    await manager.insert(
      PostMedia,
      mediaIds.map((mediaId, position) => ({ postId, mediaId, position })),
    );
  }

  private async viewOne(post: Post, viewer: Viewer | null): Promise<PostView> {
    const [view] = await this.views([post], viewer);
    return view;
  }

  private async views(
    posts: Post[],
    viewer: Viewer | null,
  ): Promise<PostView[]> {
    if (posts.length === 0) return [];
    // Posts of groups and people of other servers: their likes and
    // comments as counted there.
    const remote = await this.remoteGroups.states(viewer, posts);
    const shared = await this.sharedPosts(posts, viewer);
    const originals = [...shared.values()];
    const [actors, attached, roles, comments, likes, personas, groups] =
      await Promise.all([
        this.profiles.summaries(
          [...posts, ...originals].flatMap((post) => [
            post.authorActorId,
            post.wallActorId,
            ...(post.postedByActorId ? [post.postedByActorId] : []),
          ]),
        ),
        this.postMedia.find({
          where: {
            postId: In([...posts, ...originals].map((post) => post.id)),
          },
          order: { position: 'ASC' },
        }),
        this.groups.rolesOf(
          viewer?.actorId ?? null,
          posts.map((post) => post.wallActorId),
        ),
        this.commentCounts(posts.map((post) => post.id)),
        this.likesOfMany(
          posts.map((post) => post.id),
          viewer,
        ),
        this.personas.findMany(posts.map((post) => post.authorActorId)),
        this.groupsOf(posts),
      ]);
    const images = await this.media.images(attached.map((m) => m.mediaId));
    const stickers = await this.stickers.sent([...posts, ...originals]);
    const mediaOf = (postId: string) =>
      attached
        .filter((m) => m.postId === postId)
        .flatMap((m) => images.get(m.mediaId) ?? []);
    const sharedView = (original: Post): SharedPostView => ({
      id: original.id,
      url: original.uri,
      author: actors.get(original.authorActorId)!,
      wall: actors.get(original.wallActorId)!,
      content: original.contentHtml,
      sticker: stickers.get(sentStickerOf(original)) ?? null,
      media: mediaOf(original.id),
      createdAt: original.createdAt,
      editedAt: original.editedAt,
    });
    return Promise.all(
      posts.map(async (post) => {
        const original = post.sharedPostId
          ? shared.get(post.sharedPostId)
          : undefined;
        // On a group of another server: what it says the viewer may do
        // and know; nothing while it doesn't say.
        const elsewhere =
          actors.get(post.wallActorId)!.type === 'group' &&
          !groups.has(post.wallActorId);
        const there = elsewhere ? remote.get(post.id) : undefined;
        return {
          id: post.id,
          url: post.uri,
          author: actors.get(post.authorActorId)!,
          writtenBy: elsewhere
            ? (there?.writtenBy ?? null)
            : await this.writtenBy(viewer, post, actors, personas, roles),
          wall: actors.get(post.wallActorId)!,
          content: post.contentHtml,
          text: post.contentSource,
          visibility: post.visibility,
          sticker: stickers.get(sentStickerOf(post)) ?? null,
          media: mediaOf(post.id),
          share: post.sharedPostId
            ? { post: original ? sharedView(original) : null }
            : null,
          createdAt: post.createdAt,
          editedAt: post.editedAt,
          pinned: elsewhere
            ? !!there?.pinned
            : groups.get(post.wallActorId)?.pinnedPostId === post.id,
          ...(elsewhere && !there?.permissions && { wordsOnly: true }),
          likes: remote.has(post.id)
            ? {
                count: remote.get(post.id)!.likes,
                liked: remote.get(post.id)!.liked,
              }
            : (likes.get(post.id) ?? NO_LIKES),
          comments: remote.get(post.id)?.comments ?? comments.get(post.id) ?? 0,
          permissions: viewer
            ? {
                ...(elsewhere
                  ? NOTHING_THERE
                  : await this.permissions(
                      viewer,
                      post,
                      roles,
                      personas,
                      groups,
                    )),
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
                // A share is shared by sharing what it shares: nothing, when
                // that's gone or hidden from the viewer. It must be one that
                // could be shared itself, as any post.
                share:
                  (await this.authorization.can(
                    PostPolicy,
                    'share',
                    viewer,
                    post,
                  )) &&
                  (!post.sharedPostId ||
                    (!!original &&
                      (await this.authorization.can(
                        PostPolicy,
                        'share',
                        viewer,
                        original,
                      )))),
                pin: await this.authorization.can(
                  PostPolicy,
                  'pin',
                  viewer,
                  post,
                  actors.get(post.wallActorId)!.type === 'group'
                    ? 'group'
                    : 'person',
                  roles.get(post.wallActorId) ?? null,
                ),
                ...(elsewhere && (there?.permissions ?? NOTHING_THERE)),
              }
            : {
                edit: false,
                delete: false,
                comment: false,
                share: false,
                pin: false,
              },
        };
      }),
    );
  }

  /**
   * The posts the given ones share, by id: those still there that the viewer
   * may read, on a wall they may see. A few queries for a page, however
   * many walls the posts it shares are on.
   */
  private async sharedPosts(
    posts: Post[],
    viewer: Viewer | null,
  ): Promise<Map<string, Post>> {
    const ids = [...new Set(posts.flatMap((post) => post.sharedPostId ?? []))];
    if (ids.length === 0) return new Map();
    const originals = await whereVisible(
      this.posts
        .createQueryBuilder('post')
        .where('post.id IN (:...ids)', { ids }),
      'post',
      viewer?.actorId ?? null,
    ).getMany();
    const walls = await this.walls.visibleOf(
      originals.map((original) => original.wallActorId),
      viewer,
    );
    return new Map(
      originals
        .filter((original) => walls.has(original.wallActorId))
        .map((original) => [original.id, original]),
    );
  }

  /**
   * The settings of the groups these posts are on, by group: which post is
   * pinned there, and whether its members write as it.
   */
  private async groupsOf(posts: Post[]): Promise<Map<string, GroupSettings>> {
    const groups = await this.groupRows.find({
      select: { actorId: true, pinnedPostId: true, membersWriteAsGroup: true },
      where: {
        actorId: In([...new Set(posts.map((post) => post.wallActorId))]),
      },
    });
    return new Map(groups.map((group) => [group.actorId, group]));
  }

  /** How many like each of the posts or comments, and whether the viewer does. */
  private async likesOfMany(
    ids: readonly string[],
    viewer: Viewer | null,
  ): Promise<Map<string, LikesView>> {
    if (ids.length === 0) return new Map();
    const rows = await this.likes
      .createQueryBuilder('like')
      .select('like.postId', 'postId')
      .addSelect('COUNT(*)::int', 'count')
      .addSelect('COALESCE(BOOL_OR(like.actorId = :viewer), false)', 'liked')
      .where('like.postId IN (:...ids)', { ids: [...new Set(ids)] })
      .setParameter('viewer', viewer?.actorId ?? null)
      .groupBy('like.postId')
      .getRawMany<{ postId: string; count: number; liked: boolean }>();
    return new Map(
      rows.map((row) => [row.postId, { count: row.count, liked: row.liked }]),
    );
  }

  /** The reactions to a comment, for a viewer already known to read it. */
  private async reactionsOf(
    id: string,
    viewer: Viewer,
  ): Promise<ReactionsView> {
    const reactions = await reactionsOfMany(
      this.db.manager,
      [id],
      viewer.actorId,
    );
    return reactions.get(id) ?? NO_REACTIONS;
  }

  private async likesOf(id: string, viewer: Viewer): Promise<LikesView> {
    const likes = await this.likesOfMany([id], viewer);
    return likes.get(id) ?? NO_LIKES;
  }

  /** The authors of the comments these answer, by comment id: those still there that the viewer is shown. */
  private async answeredBy(
    comments: Post[],
    viewer: Viewer | null,
  ): Promise<Map<string, [author: string]>> {
    const ids = [...new Set(comments.flatMap((c) => c.replyToCommentId ?? []))];
    if (ids.length === 0) return new Map();
    const query = this.posts
      .createQueryBuilder('answered')
      .select(['answered.id', 'answered.authorActorId'])
      .where('answered.id IN (:...ids)', { ids })
      .andWhere('answered.deletedAt IS NULL');
    whereShownElsewhere(query, 'answered', viewer);
    return new Map(
      (await query.getMany()).map((row) => [row.id, [row.authorActorId]]),
    );
  }

  private async commentViews(
    comments: Post[],
    viewer: Viewer | null,
  ): Promise<CommentView[]> {
    if (comments.length === 0) return [];
    const answered = await this.answeredBy(comments, viewer);
    const [actors, attached, roles, likes, reactions, personas, groups] =
      await Promise.all([
        this.profiles.summaries(
          comments.flatMap((comment) => [
            comment.authorActorId,
            ...(comment.postedByActorId ? [comment.postedByActorId] : []),
            ...(answered.get(comment.replyToCommentId ?? '') ?? []),
          ]),
        ),
        this.postMedia.find({
          where: { postId: In(comments.map((comment) => comment.id)) },
          order: { position: 'ASC' },
        }),
        this.groups.rolesOf(
          viewer?.actorId ?? null,
          comments.map((comment) => comment.wallActorId),
        ),
        this.likesOfMany(
          comments.map((comment) => comment.id),
          viewer,
        ),
        reactionsOfMany(
          this.db.manager,
          comments.map((comment) => comment.id),
          viewer?.actorId ?? null,
        ),
        this.personas.findMany(
          comments.map((comment) => comment.authorActorId),
        ),
        comments.some(writtenAsGroup)
          ? this.groupsOf(comments)
          : new Map<string, GroupSettings>(),
      ]);
    const images = await this.media.images(attached.map((m) => m.mediaId));
    const stickers = await this.stickers.sent(comments);
    return Promise.all(
      comments.map(async (comment) => ({
        id: comment.id,
        postId: comment.replyToPostId!,
        replyTo: replyToOf(comment, answered, actors),
        author: actors.get(comment.authorActorId)!,
        writtenBy: await this.writtenBy(
          viewer,
          comment,
          actors,
          personas,
          roles,
        ),
        content: comment.contentHtml,
        text: comment.contentSource,
        sticker: stickers.get(sentStickerOf(comment)) ?? null,
        media: attached
          .filter((m) => m.postId === comment.id)
          .flatMap((m) => images.get(m.mediaId) ?? []),
        createdAt: comment.createdAt,
        editedAt: comment.editedAt,
        likes: likes.get(comment.id) ?? NO_LIKES,
        reactions: reactions.get(comment.id) ?? NO_REACTIONS,
        permissions: viewer
          ? await this.permissions(viewer, comment, roles, personas, groups)
          : { edit: false, delete: false },
      })),
    );
  }

  /**
   * Who wrote a post or comment as a persona or as the group, if the viewer
   * may know (`roles`: the viewer's, by group wall): a persona's owner as
   * PersonaPolicy says; the writer of what the group wrote, to its
   * moderators and up, and to themselves.
   */
  private async writtenBy(
    viewer: Viewer | null,
    post: Post,
    actors: Map<string, ActorSummary>,
    personas: Map<string, Persona>,
    roles: Map<string, GroupRole>,
  ): Promise<WrittenBy | null> {
    if (!post.postedByActorId) return null;
    const writer = actors.get(post.postedByActorId);
    const role = roles.get(post.wallActorId) ?? null;
    const persona = personas.get(post.authorActorId);
    if (persona) {
      return this.personas.writtenBy(viewer, persona, role, writer);
    }
    const knows =
      viewer !== null &&
      (viewer.actorId === post.postedByActorId || atLeast(role, 'moderator'));
    return writer && knows ? { actor: writer, visibleTo: 'moderators' } : null;
  }

  /**
   * What the viewer may do with a post or comment; `roles` and `groups` by
   * group wall, `personas` by actor id (the page's authors).
   */
  private async permissions(
    viewer: Viewer,
    post: Post,
    roles: Map<string, GroupRole>,
    personas: Map<string, Persona>,
    groups: Map<string, GroupSettings>,
  ): Promise<{ edit: boolean; delete: boolean }> {
    const role = roles.get(post.wallActorId) ?? null;
    const record = policyRecord(
      post,
      !!personas.get(post.authorActorId)?.deletedAt,
      !!groups.get(post.wallActorId)?.membersWriteAsGroup,
    );
    return {
      edit: await this.authorization.can(
        PostPolicy,
        'edit',
        viewer,
        record,
        role,
      ),
      delete: await this.authorization.can(
        PostPolicy,
        'delete',
        viewer,
        record,
        role,
      ),
    };
  }

  /**
   * For what was written as a persona or as the group: asks PostPolicy
   * again within the transaction that changes it, under the group's lock
   * (taken before any post's), with the user's role, the persona and the
   * group's settings as they are now. So a demotion, a ban, the persona's
   * deletion or the group no longer letting members write as it, that came
   * first, holds. What people write as themselves is as it was checked.
   */
  private async reauthorize(
    manager: EntityManager,
    ability: 'edit' | 'delete',
    user: Viewer,
    post: Post,
  ): Promise<void> {
    if (!post.postedByActorId) return;
    const group = await lockGroup(manager, post.wallActorId);
    const [role, persona] = await Promise.all([
      this.groups.roleOf(post.wallActorId, user.actorId, manager),
      manager.findOneBy(Persona, { actorId: post.authorActorId }),
    ]);
    await this.authorization.authorize(
      PostPolicy,
      ability,
      user,
      policyRecord(post, !!persona?.deletedAt, !!group?.membersWriteAsGroup),
      role,
    );
  }

  /**
   * The post as PostPolicy weighs it: with whether its persona was deleted,
   * or, written as the group, whether the group lets members write as it.
   */
  private async asRecord(post: Post): Promise<PostRecord> {
    const [persona, group] = await Promise.all([
      post.postedByActorId ? this.personas.find(post.authorActorId) : null,
      writtenAsGroup(post) ? this.groups.findSettings(post.wallActorId) : null,
    ]);
    return policyRecord(
      post,
      !!persona?.deletedAt,
      !!group?.membersWriteAsGroup,
    );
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

/** What of a group the views of the posts on its wall read. */
type GroupSettings = Pick<
  Group,
  'actorId' | 'pinnedPostId' | 'membersWriteAsGroup'
>;

/** What is offered on a post of a group elsewhere while its server doesn't say. */
const NOTHING_THERE = { edit: false, delete: false, pin: false };

/**
 * A comment in a group on another server, with what that server says the
 * viewer may do and know; one that doesn't say (older) takes no edits.
 */
function asThere(view: CommentView, there?: CommentThere): CommentView {
  return {
    ...view,
    replyTo: view.replyTo ?? there?.replyTo ?? null,
    writtenBy: there?.writtenBy ?? null,
    permissions: there?.permissions ?? { ...view.permissions, edit: false },
  };
}

/** Which comment a comment answers, for its view. */
function replyToOf(
  { replyToCommentId: id }: Post,
  answered: Map<string, [author: string]>,
  actors: Map<string, ActorSummary>,
): CommentView['replyTo'] {
  const author = id && actors.get(answered.get(id)?.[0] ?? '');
  return author ? { id, author } : null;
}

/** Written by someone as the group whose wall it's on. */
function writtenAsGroup(post: Post): boolean {
  return !!post.postedByActorId && post.authorActorId === post.wallActorId;
}

/**
 * What PostPolicy reads of a post, whether its persona was deleted, and
 * whether its group lets members write as it.
 */
function policyRecord(
  post: Post,
  personaDeleted: boolean,
  membersWriteAsGroup: boolean,
): PostRecord {
  return {
    authorActorId: post.authorActorId,
    wallActorId: post.wallActorId,
    visibility: post.visibility,
    stickerId: post.stickerId ?? post.stickerMediaId,
    replyToPostId: post.replyToPostId,
    postedByActorId: post.postedByActorId,
    personaDeleted,
    membersWriteAsGroup,
  };
}

/** `asActorId` for the activity log, when the user wrote as someone else. */
function asActor({ authorActorId, postedByActorId }: PostAuthor): {
  asActorId?: string;
} {
  return postedByActorId ? { asActorId: authorActorId } : {};
}

/**
 * Holds a post as live until the transaction ends, so it isn't deleted
 * while a comment is written under it; a 404 if it's gone already. Its
 * deletion locks the same row, then deletes the comments it finds.
 */
async function lockLivePost(manager: EntityManager, id: string): Promise<void> {
  if (!(await lockLivePostOrComment(manager, { id, replyToPostId: null }))) {
    throw postNotFound();
  }
}

/**
 * Lets one change of a person's reaction to a comment go at a time, until
 * the transaction ends: what it replaced is read, then written over, with
 * no other change between. A number (a hash) is locked, as there may be
 * no row yet.
 */
async function lockReaction(
  manager: EntityManager,
  actorId: string,
  postId: string,
): Promise<void> {
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `reaction:${actorId} ${postId}`,
  ]);
}
