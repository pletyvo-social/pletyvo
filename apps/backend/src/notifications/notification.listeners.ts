import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { Follow } from '../follows/follow.entity.js';
import { FRIEND_EVENTS, type FriendEvent } from '../friends/friend.events.js';
import { GROUP_EVENTS, type GroupEvent } from '../groups/group.events.js';
import { GroupMember } from '../groups/group-member.entity.js';
import { Group } from '../groups/group.entity.js';
import { canWriteAsGroup, type MemberStatus } from '../groups/group-options.js';
import { Persona } from '../personas/persona.entity.js';
import { PostLike } from '../posts/post-like.entity.js';
import { PostReaction } from '../posts/post-reaction.entity.js';
import { Post } from '../posts/post.entity.js';
import { whereVisible } from '../posts/post-visibility.js';
import {
  type LikeEvent,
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
 * request that made the change.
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

  @OnEvent(POST_EVENTS.deleted)
  postDeleted({ postId }: PostEvent): Promise<void> {
    return this.safely(async () => {
      await this.notifications.unnotifyPost(postId);
      // A deleted share: its repost is told about the original, not about it.
      await this.notifications.unnotify(`repost:${postId}`);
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
      if (!comment?.replyToPostId) return;
      const post = await this.posts.findOneBy({ id: comment.replyToPostId });
      if (!post) return;
      const answered =
        comment.replyToCommentId &&
        (await this.posts.findOneBy({
          id: comment.replyToCommentId,
          deletedAt: IsNull(),
        }));
      const replied = answered ? await this.recipientOf(answered) : null;
      const tell = async (
        type: 'reply' | 'comment',
        recipient: string | null,
      ) => {
        // Not of what they said themselves, through any of their names.
        if (!recipient || recipient === writerOf(comment)) return;
        await this.notify(
          {
            type,
            recipientActorId: recipient,
            actorId: comment.authorActorId,
            postId: post.id,
            commentId: comment.id,
            sourceKey: `${type}:${comment.id}`,
          },
          // Its post's deletion takes the comment with it.
          () => this.posts.existsBy({ id: comment.id, deletedAt: IsNull() }),
        );
      };
      await tell('reply', replied);
      const author = await this.recipientOf(post);
      if (author !== replied) await tell('comment', author);
    });
  }

  /** A comment, and its likes, are told no more once it is gone. */
  @OnEvent(POST_EVENTS.commentDeleted)
  commentDeleted({ postId }: PostEvent): Promise<void> {
    return this.safely(() => this.notifications.unnotifyComment(postId));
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
    return this.safely(() =>
      this.notifications.unnotifyLike(`like:${actorId}:${postId}`, {
        postId,
        actorId,
      }),
    );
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
    return this.safely(() =>
      this.notifications.unnotifyReaction(`reaction:${actorId}:${postId}`, {
        postId,
        actorId,
      }),
    );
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
      const moderators = await this.members.findBy({
        groupActorId: event.groupId,
        status: 'active',
        role: In(MODERATOR_ROLES),
      });
      for (const moderator of moderators) {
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
