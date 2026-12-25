import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { Outbox } from '@nestjs/outbox';
import {
  type EntityManager,
  In,
  IsNull,
  MoreThanOrEqual,
  Repository,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { groupNotice } from '../federation/federation-outbox.js';
import { UndoneLike } from '../federation/undone-like.entity.js';
import { Follow } from '../follows/follow.entity.js';
import { FRIEND_EVENTS, type FriendEvent } from '../friends/friend.events.js';
import { GROUP_EVENTS, type GroupEvent } from '../groups/group.events.js';
import { GroupMember } from '../groups/group-member.entity.js';
import {
  isNoticeType,
  NOTICE_EVENTS,
  type NoticeOver,
  type NoticeTold,
} from '../groups/group-notice.js';
import { Group } from '../groups/group.entity.js';
import { canWriteAsGroup, type MemberStatus } from '../groups/group-options.js';
import { Persona } from '../personas/persona.entity.js';
import { PostLike } from '../posts/post-like.entity.js';
import { PostReaction } from '../posts/post-reaction.entity.js';
import { Post } from '../posts/post.entity.js';
import { whereVisible } from '../posts/post-visibility.js';
import {
  type LikeEvent,
  PENDING_POST_EVENTS,
  type PendingPostFailedEvent,
  type ReactionEvent,
  POST_EVENTS,
  type PostEvent,
} from '../posts/post.events.js';
import { User } from '../users/user.entity.js';
import { NotificationStream } from './notification-stream.js';
import { MODERATOR_ROLES } from './notification-types.js';
import {
  type NotifyInput,
  NotificationsService,
} from './notifications.service.js';

/**
 * Turns other modules' events into notifications. Each runs after the
 * change is committed, on its own: a failure is logged and never fails the
 * request that made the change (`pendingPostFailed` aside).
 */
@Injectable()
export class NotificationListeners {
  private readonly logger = new Logger('Notifications');

  constructor(
    private readonly notifications: NotificationsService,
    @InjectRepository(Post) private readonly posts: Repository<Post>,
    @InjectRepository(PostLike) private readonly likes: Repository<PostLike>,
    @InjectRepository(PostReaction)
    private readonly reactions: Repository<PostReaction>,
    @InjectRepository(Actor) private readonly actors: Repository<Actor>,
    @InjectRepository(GroupMember)
    private readonly members: Repository<GroupMember>,
    @InjectRepository(Follow) private readonly follows: Repository<Follow>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Persona)
    private readonly personas: Repository<Persona>,
    @InjectRepository(Group) private readonly groups: Repository<Group>,
    @InjectRepository(UndoneLike)
    private readonly undone: Repository<UndoneLike>,
    private readonly outbox: Outbox<EntityManager>,
    private readonly live: NotificationStream,
  ) {}

  @OnEvent(FRIEND_EVENTS.requested)
  friendRequested(event: FriendEvent): Promise<void> {
    return this.safely(() =>
      this.notify(
        {
          type: 'friend_request',
          recipientActorId: event.toActorId,
          actorId: event.fromActorId,
          sourceKey: `friend_request:${event.requestId}`,
        },
        () => this.follows.existsBy({ id: event.requestId, status: 'pending' }),
      ),
    );
  }

  @OnEvent(FRIEND_EVENTS.withdrawn)
  friendWithdrawn(event: FriendEvent): Promise<void> {
    return this.safely(() =>
      this.notifications.unnotify(`friend_request:${event.requestId}`),
    );
  }

  @OnEvent(FRIEND_EVENTS.accepted)
  friendAccepted(event: FriendEvent): Promise<void> {
    return this.safely(() =>
      this.notify({
        type: 'friend_accepted',
        recipientActorId: event.fromActorId,
        actorId: event.toActorId,
        sourceKey: `friend_accepted:${event.requestId}`,
      }),
    );
  }

  /** Someone else's post on a person's wall tells its owner. */
  @OnEvent(POST_EVENTS.created)
  postCreated({ postId }: PostEvent): Promise<void> {
    return this.safely(async () => {
      const post = await this.posts.findOneBy({ id: postId });
      if (!post || post.wallActorId === post.authorActorId) return;
      const wall = await this.actors.findOneBy({ id: post.wallActorId });
      if (wall?.type !== 'person') return;
      await this.notify(
        {
          type: 'wall_post',
          recipientActorId: wall.id,
          actorId: post.authorActorId,
          postId,
          sourceKey: `wall_post:${postId}`,
        },
        () => this.posts.existsBy({ id: postId, deletedAt: IsNull() }),
      );
    });
  }

  /**
   * A post whose photos or videos couldn't be processed tells its author.
   * Unlike the others, a failure here reaches who emitted the event: the
   * post, with its text, is deleted only once this is written.
   */
  @OnEvent(PENDING_POST_EVENTS.failed, { suppressErrors: false })
  pendingPostFailed(event: PendingPostFailedEvent): Promise<void> {
    return this.notify({
      type: 'post_failed',
      recipientActorId: event.actorId,
      actorId: event.actorId,
      sourceKey: `post_failed:${event.pendingId}`,
      failedPost: { text: event.text, reason: event.failure },
    });
  }

  @OnEvent(POST_EVENTS.deleted)
  postDeleted({ postId }: PostEvent): Promise<void> {
    return this.safely(async () => {
      await this.notifications.unnotifyPost(postId);
      // A deleted share: its repost is told about the original, not about it.
      await this.notifications.unnotify(`repost:${postId}`);
      const share = await this.posts.findOneBy({ id: postId });
      const original =
        share?.sharedPostId &&
        (await this.posts.findOneBy({ id: share.sharedPostId }));
      if (!share || !original) return;
      await this.elsewhere('over', {
        type: 'repost',
        recipientActorId: await this.recipientOf(original),
        actorId: share.authorActorId,
        postId: original.id,
        sourceKey: `repost:${postId}`,
      });
    });
  }

  /**
   * A comment tells the author of the comment it answers, and the author of
   * the post it is on unless that is the same person, whoever wrote it,
   * here or on another server (`notify()` tells only people here).
   */
  @OnEvent(POST_EVENTS.commented)
  commented({ postId }: PostEvent): Promise<void> {
    return this.safely(async () => {
      const comment = await this.posts.findOneBy({
        id: postId,
        deletedAt: IsNull(),
      });
      if (!comment) return;
      for (const input of await this.toldOf(comment))
        await this.notify(
          input,
          // Its post's deletion takes the comment with it.
          () => this.posts.existsBy({ id: comment.id, deletedAt: IsNull() }),
        );
    });
  }

  /**
   * Whom a comment tells, and what; not who wrote it, through any of their
   * names. With `over`, whom it told: the comment it answers may be deleted
   * since.
   */
  private async toldOf(
    comment: Post,
    { over = false } = {},
  ): Promise<NotifyInput[]> {
    const post =
      comment.replyToPostId &&
      (await this.posts.findOneBy({ id: comment.replyToPostId }));
    if (!post) return [];
    const answered =
      comment.replyToCommentId &&
      (await this.posts.findOneBy({
        id: comment.replyToCommentId,
        ...(!over && { deletedAt: IsNull() }),
      }));
    const replied = answered ? await this.recipientOf(answered) : null;
    const author = await this.recipientOf(post);
    const told: [NotifyInput['type'], string | null][] = [
      ['reply', replied],
      ['comment', author === replied ? null : author],
    ];
    return told.flatMap(([type, recipientActorId]) =>
      recipientActorId && recipientActorId !== writerOf(comment)
        ? [
            {
              type,
              recipientActorId,
              actorId: comment.authorActorId,
              postId: post.id,
              commentId: comment.id,
              sourceKey: `${type}:${comment.id}`,
            },
          ]
        : [],
    );
  }

  /** A comment, and its likes, are told no more once it is gone. */
  @OnEvent(POST_EVENTS.commentDeleted)
  commentDeleted({ postId }: PostEvent): Promise<void> {
    return this.safely(async () => {
      await this.notifications.unnotifyComment(postId);
      const comment = await this.posts.findOneBy({ id: postId });
      if (comment)
        for (const input of await this.toldOf(comment, { over: true }))
          await this.elsewhere('over', input);
    });
  }

  /** A like of a post or a comment tells its author. */
  @OnEvent(POST_EVENTS.liked)
  postLiked({ postId, actorId }: LikeEvent): Promise<void> {
    return this.safely(async () => {
      const liked = await this.posts.findOneBy({
        id: postId,
        deletedAt: IsNull(),
      });
      if (!liked) return;
      const recipient = await this.recipientOf(liked);
      if (!recipient || recipient === actorId) return;
      // A comment's likes group under the comment, within its post.
      await this.notify(
        {
          type: 'like',
          recipientActorId: recipient,
          actorId,
          postId: liked.replyToPostId ?? liked.id,
          commentId: liked.replyToPostId ? liked.id : null,
          sourceKey: `like:${actorId}:${postId}`,
        },
        () => this.likes.existsBy({ postId, actorId }),
        () =>
          this.notifications.unnotifyLike(`like:${actorId}:${postId}`, {
            postId,
            actorId,
          }),
      );
    });
  }

  /** Unless the like is given again by now (`unnotifyLike()`). */
  @OnEvent(POST_EVENTS.unliked)
  postUnliked({ postId, actorId }: LikeEvent): Promise<void> {
    return this.safely(async () => {
      await this.notifications.unnotifyLike(`like:${actorId}:${postId}`, {
        postId,
        actorId,
      });
      await this.takenBack('like', postId, actorId);
    });
  }

  /**
   * A reaction to a comment tells its author, once: a changed emoji finds
   * the row already written, which then shows the new one.
   */
  @OnEvent(POST_EVENTS.reacted)
  commentReacted({ postId, actorId }: ReactionEvent): Promise<void> {
    return this.safely(async () => {
      const comment = await this.posts.findOneBy({
        id: postId,
        deletedAt: IsNull(),
      });
      if (!comment?.replyToPostId) return;
      const recipient = await this.recipientOf(comment);
      if (!recipient || recipient === actorId) return;
      await this.notify(
        {
          type: 'reaction',
          recipientActorId: recipient,
          actorId,
          postId: comment.replyToPostId,
          commentId: comment.id,
          sourceKey: `reaction:${actorId}:${postId}`,
        },
        () => this.reactions.existsBy({ postId, actorId }),
        () =>
          this.notifications.unnotifyReaction(`reaction:${actorId}:${postId}`, {
            postId,
            actorId,
          }),
      );
    });
  }

  /** Unless the person reacted again by now (`unnotifyReaction()`). */
  @OnEvent(POST_EVENTS.unreacted)
  commentUnreacted({ postId, actorId }: ReactionEvent): Promise<void> {
    return this.safely(async () => {
      await this.notifications.unnotifyReaction(
        `reaction:${actorId}:${postId}`,
        { postId, actorId },
      );
      await this.takenBack('reaction', postId, actorId);
    });
  }

  /**
   * A share tells who wrote the post it shares (`recipientOf()`), when they
   * may read the share itself: a friends-only share isn't for them to hear of.
   */
  @OnEvent(POST_EVENTS.shared)
  postShared({ postId }: PostEvent): Promise<void> {
    return this.safely(async () => {
      const share = await this.posts.findOneBy({
        id: postId,
        deletedAt: IsNull(),
      });
      if (!share?.sharedPostId) return;
      const original = await this.posts.findOneBy({ id: share.sharedPostId });
      if (!original) return;
      const recipient = await this.recipientOf(original);
      if (!recipient) return;
      const readable = await whereVisible(
        this.posts
          .createQueryBuilder('post')
          .where('post.id = :id', { id: postId }),
        'post',
        recipient,
      ).getExists();
      if (!readable) return;
      await this.notify(
        {
          type: 'repost',
          recipientActorId: recipient,
          actorId: share.authorActorId,
          postId: original.id,
          sourceKey: `repost:${postId}`,
        },
        // The share and what it shares: the latter's deletion takes back
        // what's told about it, but may have run before this row was there.
        async () =>
          (await this.posts.countBy({
            id: In([postId, original.id]),
            deletedAt: IsNull(),
          })) === 2,
      );
    });
  }

  @OnEvent(GROUP_EVENTS.invited)
  groupInvited(event: GroupEvent): Promise<void> {
    return this.safely(() =>
      this.notify(
        {
          type: 'group_invite',
          recipientActorId: event.memberActorId,
          actorId: event.actorId,
          groupId: event.groupId,
          sourceKey: `group_invite:${event.membershipId}`,
        },
        this.membershipIs(event.membershipId, 'invited'),
      ),
    );
  }

  /** Tells every moderator of the group (each one may approve it). */
  @OnEvent(GROUP_EVENTS.joinRequested)
  groupJoinRequested(event: GroupEvent): Promise<void> {
    return this.safely(async () => {
      for (const moderator of await this.moderatorsOf(event.groupId)) {
        await this.notify(
          {
            type: 'group_join_request',
            recipientActorId: moderator.memberActorId,
            actorId: event.memberActorId,
            groupId: event.groupId,
            sourceKey: `group_join_request:${event.membershipId}`,
          },
          this.membershipIs(event.membershipId, 'pending'),
        );
      }
    });
  }

  /** A request or an invitation ended: whoever it told isn't asked anymore. */
  @OnEvent(GROUP_EVENTS.withdrawn)
  groupWithdrawn(event: GroupEvent): Promise<void> {
    return this.safely(async () => {
      await this.notifications.unnotify(
        `group_join_request:${event.membershipId}`,
      );
      await this.notifications.unnotify(`group_invite:${event.membershipId}`);
      for (const { memberActorId } of await this.moderatorsOf(event.groupId))
        await this.elsewhere('over', {
          type: 'group_join_request',
          recipientActorId: memberActorId,
          actorId: event.memberActorId,
          groupId: event.groupId,
          sourceKey: `group_join_request:${event.membershipId}`,
        });
    });
  }

  /**
   * Requests to join show only to who moderates (`shownTo()`): someone who
   * started or stopped counts again, in every open tab.
   */
  @OnEvent(GROUP_EVENTS.accessChanged)
  groupAccessChanged(event: GroupEvent): Promise<void> {
    return this.safely(async () => {
      const user = await this.users.findOneBy({ actorId: event.memberActorId });
      if (user) await this.live.publish(user.id, { event: 'removed' });
    });
  }

  @OnEvent(GROUP_EVENTS.approved)
  groupApproved(event: GroupEvent): Promise<void> {
    return this.safely(() =>
      this.notify({
        type: 'group_join_approved',
        recipientActorId: event.memberActorId,
        actorId: event.actorId,
        groupId: event.groupId,
        sourceKey: `group_join_approved:${event.membershipId}`,
      }),
    );
  }

  /**
   * Who hears of what is done to a post or comment: its author; for one a
   * persona wrote, the persona's owner while it lives and they're an active
   * member of its group; for one written as the group, the person who wrote
   * it while they may still write as the group (one of its moderators, or a
   * member while it lets members write as it). Nobody else.
   */
  private async recipientOf(post: Post): Promise<string | null> {
    if (!post.postedByActorId) return post.authorActorId;
    const [persona, membership, group] = await Promise.all([
      this.personas.findOneBy({ actorId: post.authorActorId }),
      this.members.findOneBy({
        groupActorId: post.wallActorId,
        memberActorId: post.postedByActorId,
        status: 'active',
      }),
      this.groups.findOneBy({ actorId: post.wallActorId }),
    ]);
    if (!membership) return null;
    if (persona) return persona.deletedAt ? null : post.postedByActorId;
    return canWriteAsGroup(membership.role, !!group?.membersWriteAsGroup)
      ? post.postedByActorId
      : null;
  }

  /**
   * `current`: whether what happened still stands, asked once the row is
   * written, so an undo that came first takes it back (`notify()`).
   */
  private async notify(
    input: NotifyInput,
    current?: () => Promise<boolean>,
    undo?: () => Promise<void>,
  ): Promise<void> {
    await this.notifications.notify(input, { current, undo });
    await this.elsewhere('told', input);
  }

  /**
   * What a member on another server would be told of what is on the wall of
   * a group here, or was: their server is (GroupNotices), and tells them.
   * Nothing for anyone here, nor about anything else.
   */
  private async elsewhere(
    change: 'told' | 'over',
    input: Omit<NotifyInput, 'recipientActorId'> & {
      recipientActorId: string | null;
    },
  ): Promise<void> {
    const { type, recipientActorId, actorId } = input;
    if (!isNoticeType(type) || !recipientActorId) return;
    if (recipientActorId === actorId) return;
    const recipient = await this.actors.findOneBy({ id: recipientActorId });
    if (!recipient || recipient.domain === null) return;
    const post = input.postId
      ? await this.posts.findOneBy({ id: input.postId })
      : null;
    const group = await this.actors.findOneBy({
      id: input.groupId ?? post?.wallActorId ?? recipient.id,
      type: 'group',
      domain: IsNull(),
    });
    if (!group) return;
    const written = type === 'comment' || type === 'reply';
    const answered =
      type === 'reply' &&
      (await this.posts.findOneBy({ id: input.commentId! }));
    await this.posts.manager.transaction(async (manager) => {
      await this.outbox.add(
        manager,
        groupNotice(change, {
          type,
          groupId: group.id,
          recipientActorId,
          actorId,
          subjectId: answered
            ? (answered.replyToCommentId ?? null)
            : written
              ? post!.id
              : (input.commentId ?? post?.id ?? null),
          sourceId: written
            ? input.commentId!
            : type === 'repost' || type === 'group_join_request'
              ? input.sourceKey.slice(type.length + 1)
              : null,
        }),
      );
    });
  }

  /** A like or a reaction taken back: over for its author's server, when that was told. */
  private async takenBack(
    type: 'like' | 'reaction',
    postId: string,
    actorId: string,
  ): Promise<void> {
    const post = await this.posts.findOneBy({ id: postId });
    if (!post) return;
    await this.elsewhere('over', {
      type,
      recipientActorId: await this.recipientOf(post),
      actorId,
      postId: post.replyToPostId ?? post.id,
      commentId: post.replyToPostId ? post.id : null,
      sourceKey: `${type}:${actorId}:${postId}`,
    });
  }

  /** What a group's server told for a member of it here (RemoteGroupNotices). */
  @OnEvent(NOTICE_EVENTS.told)
  noticeTold({ groupUri, said, ...input }: NoticeTold): Promise<void> {
    return this.safely(() =>
      this.notifications.notify(input, {
        // Said to be over since, however late this was read.
        current: async () =>
          !(await this.undone.existsBy({
            uri: input.activityUri,
            actorUri: groupUri,
            createdAt: MoreThanOrEqual(said),
          })),
      }),
    );
  }

  @OnEvent(NOTICE_EVENTS.over)
  noticeOver({ sourceKey }: NoticeOver): Promise<void> {
    return this.safely(() => this.notifications.unnotify(sourceKey));
  }

  private moderatorsOf(groupActorId: string): Promise<GroupMember[]> {
    return this.members.findBy({
      groupActorId,
      status: 'active',
      role: In(MODERATOR_ROLES),
    });
  }

  private membershipIs(
    id: string,
    status: MemberStatus,
  ): () => Promise<boolean> {
    return () => this.members.existsBy({ id, status });
  }

  private async safely(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(
        'Writing a notification failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}

/** The person who wrote a post or comment, whatever name it went out in. */
function writerOf(post: Post): string {
  return post.postedByActorId ?? post.authorActorId;
}
