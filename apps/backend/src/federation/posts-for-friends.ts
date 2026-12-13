import { type EntityManager, IsNull } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { deletePost } from '../posts/delete-post.js';
import { friendIdsSql } from '../posts/post-visibility.js';
import { Post } from '../posts/post.entity.js';

/** Whether a local person is a friend of the remote actor `remoteId`. */
export function befriendedHere(
  manager: EntityManager,
  remoteId: string,
): Promise<boolean> {
  return manager
    .createQueryBuilder(Actor, 'local')
    .where('local.domain IS NULL')
    .andWhere(`local.id IN (${friendIdsSql('remoteId')})`, { remoteId })
    .getExists();
}

/**
 * A friendship between a person here and one on another server
 * (`remoteId`) ended, whichever side ended it (FriendsService.unfriend(),
 * RemoteFriendships), in the caller's transaction that deleted its follows,
 * with both people's actor rows locked (FollowsService.pair(), lock()).
 * Once nobody here is a friend of theirs, their posts for friends stored
 * here go, as their deletion takes them (`deletePost()`: comments, likes,
 * and what was told about them): their server sends edits and deletions to
 * their friends alone, so none would reach here any more, and a later
 * friendship would bring back a post they may have deleted since. They go
 * with the friendship or not at all: a failure here fails the change that
 * ended it. A friendship with someone else here that starts meanwhile waits
 * for the remote actor's row (FollowsService.lock()), so it isn't missed;
 * inserts that only refer to the row (a like, a comment) don't, so they
 * can't deadlock with this, and one that holds its post already
 * (lockLivePostOrComment) is deleted with it. Deleting again finds nothing,
 * so running twice changes nothing.
 * The ids of the posts deleted: the caller emits `post.deleted` for each
 * once committed, so notifications about them go (NotificationListeners).
 */
export async function forgetPostsForFriends(
  manager: EntityManager,
  remoteId: string,
): Promise<string[]> {
  if (await befriendedHere(manager, remoteId)) return [];
  const posts = await manager.findBy(Post, {
    authorActorId: remoteId,
    visibility: 'followers',
    replyToPostId: IsNull(),
    deletedAt: IsNull(),
  });
  const gone: string[] = [];
  for (const post of posts) {
    if (await deletePost(manager, post)) gone.push(post.id);
  }
  return gone;
}
