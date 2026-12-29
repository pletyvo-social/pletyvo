import { Global, Injectable, Logger, Module } from '@nestjs/common';

/**
 * What people do on the instance, one log entry each. Add a name here for
 * every new action (`post.created`, `post.liked`, ...).
 */
export type ActivityEvent =
  | 'group_chat.created'
  | 'group_chat.deleted'
  | 'group_chat.renamed'
  | 'group_chat.invited'
  | 'group_chat.invites_renewed'
  | 'group_chat.invitation_declined'
  | 'group_chat.invitation_cancelled'
  | 'group_chat.joined'
  | 'group_chat.left'
  | 'group_chat.member_removed'
  | 'group_chat.key_added'
  | 'group_chat.message_sent'
  | 'group_chat.muted'
  | 'group_chat.unmuted'
  | 'sticker_pack.created'
  | 'sticker_pack.updated'
  | 'sticker_pack.deleted'
  | 'sticker_pack.collected'
  | 'sticker_pack.uncollected'
  | 'sticker_pack.reordered'
  | 'sticker_pack.taken_down'
  | 'sticker.taken_down'
  | 'user.registered'
  | 'signup.started'
  | 'signup.code_resent'
  | 'signup.code_rejected'
  | 'user.signed_in'
  | 'user.sign_in_failed'
  | 'user.signed_out'
  | 'user.signed_out_everywhere'
  | 'session.ended'
  | 'session.reuse_detected'
  | 'profile.updated'
  | 'profile.settings_updated'
  | 'post.created'
  // A post with photos or videos to process was sent, taken back, or given
  // up on (`post.created` follows when it is published).
  | 'pending_post.created'
  | 'pending_post.cancelled'
  | 'pending_post.failed'
  | 'post.edited'
  | 'post.deleted'
  | 'post.liked'
  | 'post.unliked'
  | 'post.shared'
  // A moderator pinned a post written as the group to its wall, or unpinned it.
  | 'post.pinned'
  | 'post.unpinned'
  | 'comment.created'
  | 'comment.edited'
  | 'comment.deleted'
  | 'comment.liked'
  | 'comment.unliked'
  // A reaction to a comment given or changed, or taken back (never which emoji).
  | 'comment.reacted'
  | 'comment.unreacted'
  | 'group.created'
  | 'group.updated'
  | 'group.joined'
  | 'group.join_requested'
  | 'group.left'
  | 'group.member_invited'
  | 'group.member_approved'
  | 'group.member_role_changed'
  | 'group.member_banned'
  | 'group.member_removed'
  // A member made, changed or deleted a persona in a group (`targetActorId`
  // the persona's).
  | 'persona.created'
  | 'persona.updated'
  | 'persona.deleted'
  | 'friend.requested'
  | 'friend.accepted'
  | 'friend.request_declined'
  | 'friend.request_withdrawn'
  | 'friend.removed'
  | 'media.uploaded'
  | 'album.created'
  | 'album.updated'
  | 'album.deleted'
  | 'album.photos_added'
  | 'album.photo_updated'
  | 'album.photo_removed'
  // An administrator acted on a person of this server (`userId` and
  // `actorId` the administrator's, `targetActorId` the person's; never the
  // reason).
  | 'moderation.blocked'
  | 'moderation.block_changed'
  | 'moderation.unblocked'
  | 'moderation.banned'
  | 'moderation.unbanned'
  | 'moderation.verified'
  | 'moderation.unverified'
  // An administrator blocked a server by domain, or lifted it (`userId` and
  // `actorId` the administrator's, `blockedDomainId` the rule's).
  | 'moderation.domain_blocked'
  | 'moderation.domain_unblocked'
  // An administrator changed the server's rules (never what they say).
  | 'moderation.rules_updated'
  // A person turned encrypted messages on, started over with new keys, or
  // sealed their root secret under a new recovery key.
  | 'e2ee.set_up'
  | 'e2ee.reset'
  | 'e2ee.recovery_changed'
  // Encrypted messages (`conversationId`, `messageId`, `attachmentId`; never
  // who a conversation is with, nor anything of what was sent). A person
  // opened a conversation, accepted or declined a request, added a chat
  // key, sent or deleted a message, uploaded an encrypted file.
  | 'conversation.opened'
  | 'conversation.accepted'
  | 'conversation.retention_changed'
  | 'conversation.declined'
  | 'conversation.key_added'
  | 'message.sent'
  | 'message.deleted'
  // A person reacted to a message (the emoji is encrypted), or took it back.
  | 'message.reacted'
  | 'message.unreacted'
  | 'attachment.uploaded'
  // A person blocked someone, or took the block back.
  | 'block.added'
  | 'block.removed'
  | 'notification.settings_updated'
  | 'notification.read'
  | 'notification.read_all'
  | 'notification.dismissed'
  // A browser took Web Push for a sign-in, or stopped.
  | 'push.subscribed'
  | 'push.unsubscribed'
  // A person or group on another server followed or unfollowed a local one.
  | 'federation.followed'
  | 'federation.unfollowed'
  // A person on another server asked a local one to be friends, took it
  // back, accepted or turned down a local one's request, or ended a
  // friendship (`actorId` theirs, `targetActorId` the local person's).
  | 'federation.friend_requested'
  | 'federation.friend_withdrawn'
  | 'federation.friend_accepted'
  | 'federation.friend_declined'
  | 'federation.friend_removed'
  // A user looked up a person or group on another server by address.
  | 'federation.actor_looked_up'
  // Someone on another server liked a local post or comment, or took it back.
  | 'federation.liked'
  | 'federation.unliked'
  // Someone on another server reacted to a local comment, or took it back
  // (never which emoji).
  | 'federation.reacted'
  | 'federation.unreacted'
  // Someone on another server reacted to a message in a conversation with
  // a person here (the emoji is encrypted), or took it back.
  | 'federation.message_reacted'
  | 'federation.message_unreacted'
  // A person on another server sent a post, an edit of it, or its deletion
  // (`actorId` theirs, `postId` the stored post).
  | 'federation.post_received'
  | 'federation.group_invited'
  // A group's server told of something for a member here.
  | 'federation.group_notice'
  | 'group.remote_joined'
  | 'group.remote_join_requested'
  | 'group.remote_left'
  | 'group.remote_updated'
  | 'group.remote_member_invited'
  | 'group.remote_member_changed'
  | 'group.remote_member_removed'
  | 'federation.group_approved'
  | 'federation.group_membership_ended'
  | 'federation.post_updated'
  | 'federation.post_deleted'
  // A person on another server shared a post here, quoting it (`actorId`
  // theirs, `postId` the stored share).
  | 'federation.shared'
  // A person on another server commented on a post here (one of ours or
  // one stored from their server), edited their comment or deleted it
  // (`actorId` theirs, `postId` the post, `commentId` the stored comment).
  | 'federation.commented'
  | 'federation.comment_updated'
  | 'federation.comment_deleted'
  | 'federation.comment_removed';

/**
 * The only fields an entry can carry: ids. No emails, names, handles, IPs,
 * user agents or text people wrote, so the logs hold no personal data.
 */
export interface ActivityIds {
  userId?: string;
  actorId?: string;
  groupId?: string;
  /** Whom an action was done to: the member banned, invited, ... */
  targetActorId?: string;
  /** Whom a post or comment was written as, when not the user: a persona or the group. */
  asActorId?: string;
  postId?: string;
  /** A post whose files are being processed; the post it becomes has another id. */
  pendingPostId?: string;
  /** A comment; `postId` is then the post it is under. */
  commentId?: string;
  mediaId?: string;
  packId?: string;
  stickerId?: string;
  albumId?: string;
  conversationId?: string;
  messageId?: string;
  /** An encrypted file of a message. */
  attachmentId?: string;
  /** A rule blocking servers by domain. */
  blockedDomainId?: string;
  /** A sign-in (refresh token family). */
  sessionId?: string;
  /** A sign-up waiting for its emailed code (no user exists yet). */
  signupId?: string;
}

const WARNINGS: ReadonlySet<ActivityEvent> = new Set([
  'session.reuse_detected',
]);

/**
 * `activity.record('user.registered', { userId, actorId })` logs
 * `{ event: 'user.registered', userId, actorId }` (context `Activity`).
 */
@Injectable()
export class ActivityLog {
  private readonly logger = new Logger('Activity');

  record(event: ActivityEvent, ids: ActivityIds = {}): void {
    const entry: Record<string, string> = { event };
    // Copied key by key: whatever else an object carries never reaches the log.
    for (const key of ACTIVITY_ID_KEYS) {
      const value = ids[key];
      if (value) entry[key] = value;
    }
    if (WARNINGS.has(event)) this.logger.warn(entry);
    else this.logger.log(entry);
  }
}

const ACTIVITY_ID_KEYS = [
  'userId',
  'actorId',
  'groupId',
  'targetActorId',
  'asActorId',
  'postId',
  'pendingPostId',
  'commentId',
  'mediaId',
  'packId',
  'stickerId',
  'albumId',
  'conversationId',
  'messageId',
  'attachmentId',
  'sessionId',
  'signupId',
  'blockedDomainId',
] as const satisfies readonly (keyof ActivityIds)[];

@Global()
@Module({ providers: [ActivityLog], exports: [ActivityLog] })
export class ActivityLogModule {}
