import type { NewOutboxMessage, OnOutboxMessage } from '@nestjs/outbox';
import { newId } from '../common/ids.js';
import {
  FRIEND_EVENTS,
  type FriendRemovedEvent,
  type FriendRequestEvents,
} from '../friends/friend.events.js';
import {
  type LikeEvent,
  POST_EVENTS,
  type ReactionEvent,
} from '../posts/post.events.js';
import type { Post } from '../posts/post.entity.js';
import type { GroupDepartureInput } from '../group-chats/group-chat.schemas.js';
import type { GroupNoticeContent } from '../group-chats/group-chat-notice.js';
import type { GroupNotice } from '../groups/group-notice.js';

/**
 * What other servers are sent goes through the outbox
 * (src/database/outbox.module.ts): each change here that one must be told
 * of records a message in the transaction that makes the change, so a
 * change is never committed without it, nor a message without its change.
 * Once committed, the relay hands it to its handler, which hands the
 * activities to Fedify's queue (retried there while a server is down), and
 * deletes it only after that worked. A hand-off that fails, or runs out
 * of time, is tried again (FederationHandOffs); one the process didn't
 * live to make is made after a restart. So each is sent at least once,
 * rarely twice: a hand-off that worked but wasn't noted as done goes
 * again, with the same activity ids, which other servers drop the second
 * time.
 *
 * A message holds what to send, not the activity: the change's ids, as its
 * event has them, and its own id, which the ids of the Accept, Reject and
 * Undo it sends are made from (`{actor}#accepts/{message id}`), so a
 * message tried again sends the same activities. Its handler builds them
 * when the message's turn comes, from what is stored then: nothing for what
 * ended meanwhile, nothing new from a person other servers can't see any
 * more (but to their friends there, who count as signed in), and to whom a
 * post is for at that moment.
 *
 * Messages with the same key are handed off one at a time, in the order
 * their transactions committed, whichever instance recorded them, and
 * their activities reach Fedify's queue in that order: a try that ran out
 * of time sends nothing after, and a send it had under way is waited for
 * before the next of its key (FederationHandOffs, which says what is left
 * across instances). Keys:
 *
 * - a pair of actors (`pairKey()`): friendship activities, those of what
 *   the local person did (FriendFederation) and those answering what came
 *   from the other server (FollowActivities) alike;
 * - a post (`postKey()`): its changes, and those of its comments, so a
 *   reply never goes out before the post it replies to;
 * - a person's like of a post or comment (`likeKey()`): a Like before its
 *   Undo;
 * - a conversation (`conversationKey()`): its messages in the order they
 *   were sent, and a deletion after the message it deletes;
 * - a local person or group (`actorKey()`): the Updates of its document,
 *   so hiding a profile goes out after the edits made before it.
 *
 * A message is recorded last in its transaction: recording one locks its
 * key until the commit, and nothing waits while holding that lock. One
 * transaction records one message with a key at most.
 *
 * Two kinds send nothing: the wall of a new friend to be read
 * (`friendWall()`), and a post read for a share to be checked
 * (`quotedPostKept()`). They are here to be done as surely.
 *
 * Notifications and other listeners in this process still take the
 * events (`@nestjs/event-emitter`), emitted after the commit.
 */

/** How handlers take messages: every delivery runs them (`inbox: false`). */
export function consumer(name: string): Parameters<typeof OnOutboxMessage>[1] {
  // Duplicates are rare and harmless (same activity ids), so no inbox
  // table to write per message, nor to prune.
  return { consumer: name, inbox: false };
}

/** A local person's change to a friendship with a remote one (FriendFederation). */
export function friendChange<Name extends keyof FriendRequestEvents>(
  name: Name,
  event: FriendRequestEvents[Name],
): NewOutboxMessage<FriendRequestEvents[Name]> {
  return message(name, pairKey(event.fromActorId, event.toActorId), event);
}

/** A local person ended a friendship with a remote one (FriendFederation). */
export function friendRemoved(
  event: FriendRemovedEvent,
): NewOutboxMessage<FriendRemovedEvent> {
  return message(
    FRIEND_EVENTS.removed,
    pairKey(event.actorId, event.otherActorId),
    event,
  );
}

/** Topic of a new friend's wall, on another server, to be read (FriendWallsJobs). */
export const FRIEND_WALL_TOPIC = 'friend.wall';

/** By reference: whoever reads the wall reads both as they are by then. */
export interface FriendWall {
  /** The person here, in whose name the wall is asked for. */
  actorId: string;
  /** Their new friend on another server. */
  friendId: string;
}

/**
 * Someone here and a person on another server became friends, whoever of
 * them made it so: recorded with the friendship.
 */
export function friendWall(wall: FriendWall): NewOutboxMessage<FriendWall> {
  // No key: nothing it does has to come before or after anything else.
  return message(FRIEND_WALL_TOPIC, null, wall);
}

/** Topic of a post kept here for a share of it, to be checked (RemotePosts). */
export const QUOTED_POST_TOPIC = 'post.quoted_kept';

/** A post of another server was read and kept for a share of it. */
export interface QuotedPostKept {
  postId: string;
}

export function quotedPostKept(
  kept: QuotedPostKept,
): NewOutboxMessage<QuotedPostKept> {
  return message(QUOTED_POST_TOPIC, null, kept);
}

/** The topic of each change to a post, or to a comment (FederationDelivery). */
export const POST_TOPICS = {
  post: {
    created: POST_EVENTS.created,
    edited: POST_EVENTS.edited,
    deleted: POST_EVENTS.deleted,
  },
  comment: {
    created: POST_EVENTS.commented,
    edited: POST_EVENTS.commentEdited,
    deleted: POST_EVENTS.commentDeleted,
  },
} as const;

/**
 * A local post or comment made, edited or deleted (FederationDelivery),
 * keyed by its post: a comment's by the post it is under.
 */
export function postChange(
  post: Pick<Post, 'id' | 'replyToPostId'>,
  change: 'created' | 'edited' | 'deleted' | 'sticker_removed',
): NewOutboxMessage<{ postId: string; stickerRemoved?: boolean }> {
  const topics = post.replyToPostId ? POST_TOPICS.comment : POST_TOPICS.post;
  return message(
    topics[change === 'sticker_removed' ? 'edited' : change],
    postKey(post.replyToPostId ?? post.id),
    {
      postId: post.id,
      ...(change === 'sticker_removed' ? { stickerRemoved: true } : {}),
    },
  );
}

/** A local person's like given or taken back, with its Like's id (LikeFederation). */
export function likeChange(
  change: 'liked' | 'unliked',
  event: LikeEvent & { uri: string },
): NewOutboxMessage<LikeEvent> {
  return message(
    POST_EVENTS[change],
    likeKey(event.actorId, event.postId),
    event,
  );
}

/**
 * A local person's reaction to a comment written on another server, given,
 * changed or taken back, with its EmojiReact's id (and, on a change, the
 * id of the one it replaces). Keyed as likes are: in order per person and
 * comment.
 */
export function reactionChange(
  change: 'reacted' | 'unreacted',
  event: ReactionEvent & { uri: string },
): NewOutboxMessage<ReactionEvent> {
  return message(
    POST_EVENTS[change],
    likeKey(event.actorId, event.postId),
    event,
  );
}

/** Topics of what goes back for a Follow from another server (FollowActivities). */
export const FOLLOW_TOPICS = {
  activity: 'follow.activity',
  turnedDown: 'follow.turned_down',
} as const;

/**
 * What a change made by another server's activity sends back to it, from
 * the local actor `localActorId` to the remote one `remoteActorId`: an
 * Accept or a Reject of the remote's Follow of the local one, or an Undo of
 * the local one's Follow of the remote (RemoteFriendships, and a group's
 * follower, InboxHandlers). `followUri` is that Follow's id.
 */
export interface FollowActivity {
  type: 'Accept' | 'Reject' | 'Undo';
  localActorId: string;
  remoteActorId: string;
  followUri: string;
}

export function followActivity(
  activity: FollowActivity,
): NewOutboxMessage<FollowActivity> {
  return message(
    FOLLOW_TOPICS.activity,
    pairKey(activity.localActorId, activity.remoteActorId),
    activity,
  );
}

/**
 * A Follow of the local person `localActorId` turned down with a Reject,
 * from someone the friends API could never answer (InboxHandlers): nothing
 * of them is stored, so where to send it is kept here.
 */
export interface TurnedDownFollow {
  localActorId: string;
  follower: { uri: string; inboxUrl: string; sharedInboxUrl: string | null };
  followUri: string;
}

export function turnedDownFollow(
  turnedDown: TurnedDownFollow,
): NewOutboxMessage<TurnedDownFollow> {
  // No key: it tells of no change here, so it waits on nothing.
  return message(FOLLOW_TOPICS.turnedDown, null, turnedDown);
}

/**
 * Topics of what an encrypted conversation with a person on another
 * Pletyvo server sends there (src/conversations records them).
 */
export const MESSAGE_TOPICS = {
  sent: 'message.sent',
  deleted: 'message.deleted',
  accepted: 'conversation.accepted',
  reacted: 'message.reacted',
  unreacted: 'message.unreacted',
} as const;

/** A local person sent a message to someone on another server. */
export interface MessageSent {
  conversationId: string;
  messageId: string;
}

export function messageSent(sent: MessageSent): NewOutboxMessage<MessageSent> {
  return message(
    MESSAGE_TOPICS.sent,
    conversationKey(sent.conversationId),
    sent,
  );
}

/**
 * A local person deleted a message they had sent to someone on another
 * server. The row is empty by then: what to name is kept here.
 */
export interface MessageDeleted {
  conversationId: string;
  /** The message's permanent id (`InstanceUrls.message()`). */
  uri: string;
  senderActorId: string;
  recipientActorId: string;
}

export function messageDeleted(
  deleted: MessageDeleted,
): NewOutboxMessage<MessageDeleted> {
  return message(
    MESSAGE_TOPICS.deleted,
    conversationKey(deleted.conversationId),
    deleted,
  );
}

/**
 * A local person reacted to a message of a conversation with someone on
 * another server, or changed their reaction: what is stored when its turn
 * comes is sent.
 */
export interface MessageReacted {
  conversationId: string;
  messageId: string;
  actorId: string;
}

export function messageReacted(
  reacted: MessageReacted,
): NewOutboxMessage<MessageReacted> {
  return message(
    MESSAGE_TOPICS.reacted,
    conversationKey(reacted.conversationId),
    reacted,
  );
}

/**
 * A local person took back their reaction to a message of a conversation
 * with someone on another server. The row is gone by then: what to name is
 * kept here.
 */
export interface MessageUnreacted {
  conversationId: string;
  /** The message's permanent id. */
  messageUri: string;
  actorId: string;
  /** The reaction's id between servers, as its `EmojiReact` had it. */
  uri: string;
  /** When it was taken back (ISO): a reaction given after it stays. */
  at: string;
}

export function messageUnreacted(
  unreacted: MessageUnreacted,
): NewOutboxMessage<MessageUnreacted> {
  return message(
    MESSAGE_TOPICS.unreacted,
    conversationKey(unreacted.conversationId),
    unreacted,
  );
}

/** A local person accepted the request of someone on another server. */
export interface ConversationAccepted {
  conversationId: string;
}

export function conversationAccepted(
  accepted: ConversationAccepted,
): NewOutboxMessage<ConversationAccepted> {
  return message(
    MESSAGE_TOPICS.accepted,
    conversationKey(accepted.conversationId),
    accepted,
  );
}

/**
 * What a group's moderators decided about a member of another Pletyvo
 * server, told to that server (GroupMembershipFederation): invited,
 * approved, a request refused or an invitation taken back (`was` says
 * which), removed (kicked or banned).
 */
export const GROUP_MEMBER_TOPICS = {
  invited: 'group_member.invited',
  approved: 'group_member.approved',
  refused: 'group_member.refused',
  removed: 'group_member.removed',
  roleChanged: 'group_member.role_changed',
} as const;

export interface GroupMemberChange {
  groupActorId: string;
  memberActorId: string;
  /** The membership row the change was about (deleted by now for refused and removed). */
  membershipId: string;
  /** What a refused row was: a request, or an invitation. */
  was?: 'pending' | 'invited';
}

/**
 * A change of a remote person's membership, recorded in the transaction
 * that makes it; one group and person's changes go out in order.
 */
export function groupMemberChange(
  kind: keyof typeof GROUP_MEMBER_TOPICS,
  change: GroupMemberChange,
): NewOutboxMessage<GroupMemberChange> {
  return message(
    GROUP_MEMBER_TOPICS[kind],
    pairKey(change.groupActorId, change.memberActorId),
    change,
  );
}

/** Topics of what a group's member on another server is told of (GroupNotices). */
export const NOTICE_TOPICS = {
  told: 'group_notice.told',
  over: 'group_notice.over',
} as const;

/**
 * Something that happened, or is over, for a member of a group here on
 * another server; in order per member and thing.
 */
export function groupNotice(
  change: keyof typeof NOTICE_TOPICS,
  notice: GroupNotice,
): NewOutboxMessage<GroupNotice> {
  const { type, recipientActorId, actorId, subjectId, sourceId } = notice;
  return message(
    NOTICE_TOPICS[change],
    `notice:${recipientActorId} ${type} ${sourceId ?? `${actorId} ${subjectId}`}`,
    notice,
  );
}

/** Topics of encrypted group chats with people of other servers (src/group-chats). */
export const GROUP_CHAT_TOPICS = {
  told: 'group_chat.told',
  left: 'group_chat.left',
  keysReplaced: 'group_chat.keys_replaced',
} as const;

/**
 * Something happened in a group chat of this server, for its people on
 * one other server. Where they stand is read when its turn comes.
 */
export interface GroupChatPassed {
  chatId: string;
  groupId: string;
  ownerId: string;
  actorIds: string[];
  what: GroupNoticeContent['what'];
  messageId?: string;
  keyId?: string;
  /** Who wrote, or invited. */
  senderId?: string;
}

/** In the transaction of what happened; one chat's go to a server in order. */
export function groupChatPassed(
  domain: string,
  passed: GroupChatPassed,
): NewOutboxMessage<GroupChatPassed> {
  return message(
    GROUP_CHAT_TOPICS.told,
    `group-chat:${passed.chatId} ${domain}`,
    passed,
  );
}

/**
 * A local person's or group's change that other servers show (ActorFederation):
 * the name, bio, avatar or cover of either, the visibility of a person's
 * profile, whether a group is hidden from search.
 */
export const ACTOR_TOPICS = { updated: 'actor.updated' } as const;

export interface ActorUpdated {
  actorId: string;
  /**
   * The person just hid their profile: their hidden document goes out this
   * once, though nothing else does while it stays hidden.
   */
  hidden?: true;
}

/**
 * A change of a local actor's document, recorded in its transaction; one
 * actor's go out in order, each with the document as it is at its turn.
 */
export function actorUpdated(
  change: ActorUpdated,
): NewOutboxMessage<ActorUpdated> {
  return message(ACTOR_TOPICS.updated, actorKey(change.actorId), change);
}

/** Friendship activities between two actors, either way round. */
export function pairKey(actorId: string, otherActorId: string): string {
  return `pair:${[actorId, otherActorId].sort().join(' ')}`;
}

/** A post's changes and its comments'. */
export function postKey(postId: string): string {
  return `post:${postId}`;
}

/** What a conversation sends to the other person's server, in order. */
export function conversationKey(conversationId: string): string {
  return `conversation:${conversationId}`;
}

/** The changes of a local actor's document. */
export function actorKey(actorId: string): string {
  return `actor:${actorId}`;
}

/** A person's like of a post or comment. */
export function likeKey(actorId: string, postId: string): string {
  return `like:${actorId} ${postId}`;
}

function message<P>(
  topic: string,
  key: string | null,
  payload: P,
): NewOutboxMessage<P> {
  return { id: newId(), topic, key, payload };
}

/** Someone here left a chat of another server, or declined, while it was silent. */
export interface LeftElsewhere {
  actorId: string;
  /** The chat's owner, on its server. */
  ownerId: string;
  chatId: string;
  proof: GroupDepartureInput | null;
  /** The owner's signature on the invitation they declined, if they weren't in it. */
  declined: string | null;
}

/** With the deletion of their row, in one transaction. */
export function leftElsewhere(
  left: LeftElsewhere,
): NewOutboxMessage<LeftElsewhere> {
  return message(
    GROUP_CHAT_TOPICS.left,
    `group-chat:${left.chatId} ${left.actorId}`,
    left,
  );
}

/** Someone here started over with new keys: for a server whose group chats they were in. */
export interface KeysReplacedElsewhere {
  actorId: string;
  /** An owner of one of them, on that server. */
  ownerId: string;
}

/** One person's go to a server in order: the record sent is the current one. */
export function keysReplacedElsewhere(
  domain: string,
  replaced: KeysReplacedElsewhere,
): NewOutboxMessage<KeysReplacedElsewhere> {
  return message(
    GROUP_CHAT_TOPICS.keysReplaced,
    `group-chat-keys:${replaced.actorId} ${domain}`,
    replaced,
  );
}
