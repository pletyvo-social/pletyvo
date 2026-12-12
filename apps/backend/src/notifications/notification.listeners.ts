import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { FRIEND_EVENTS, type FriendEvent } from '../friends/friend.events.js';
import { GROUP_EVENTS, type GroupEvent } from '../groups/group.events.js';
import { GroupMember } from '../groups/group-member.entity.js';
import { Post } from '../posts/post.entity.js';
import { POST_EVENTS, type PostEvent } from '../posts/post.events.js';
import {
  type NotifyInput,
  NotificationsService,
} from './notifications.service.js';

/** Roles that see and approve requests to join (GroupPolicy.moderate). */
const MODERATORS = ['moderator', 'admin', 'owner'] as const;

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
    @InjectRepository(Actor) private readonly actors: Repository<Actor>,
    @InjectRepository(GroupMember)
    private readonly members: Repository<GroupMember>,
  ) {}

  @OnEvent(FRIEND_EVENTS.requested)
  friendRequested(event: FriendEvent): Promise<void> {
    return this.safely(() =>
      this.notify({
        type: 'friend_request',
        recipientActorId: event.toActorId,
        actorId: event.fromActorId,
        sourceKey: `friend_request:${event.requestId}`,
      }),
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
      await this.notify({
        type: 'wall_post',
        recipientActorId: wall.id,
        actorId: post.authorActorId,
        postId,
        sourceKey: `wall_post:${postId}`,
      });
    });
  }

  @OnEvent(POST_EVENTS.deleted)
  postDeleted({ postId }: PostEvent): Promise<void> {
    return this.safely(() => this.notifications.unnotifyPost(postId));
  }

  @OnEvent(GROUP_EVENTS.invited)
  groupInvited(event: GroupEvent): Promise<void> {
    return this.safely(() =>
      this.notify({
        type: 'group_invite',
        recipientActorId: event.memberActorId,
        actorId: event.actorId,
        groupId: event.groupId,
        sourceKey: `group_invite:${event.membershipId}`,
      }),
    );
  }

  /** Tells every moderator of the group (each one may approve it). */
  @OnEvent(GROUP_EVENTS.joinRequested)
  groupJoinRequested(event: GroupEvent): Promise<void> {
    return this.safely(async () => {
      const moderators = await this.members.findBy({
        groupActorId: event.groupId,
        status: 'active',
        role: In(MODERATORS),
      });
      for (const moderator of moderators) {
        await this.notify({
          type: 'group_join_request',
          recipientActorId: moderator.memberActorId,
          actorId: event.memberActorId,
          groupId: event.groupId,
          sourceKey: `group_join_request:${event.membershipId}`,
        });
      }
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

  private async notify(input: NotifyInput): Promise<void> {
    await this.notifications.notify(input);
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
