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
 * `befriendedHere()`, held so until the caller's transaction ends: the
 * remote actor's row is read `FOR SHARE`, which waits for a friendship
 * change of theirs in progress (FollowsService.lock()) and makes the next
 * one wait. So a post for their friends that the transaction writes
 * because one is here isn't missed by the change that ends the last
 * friendship: that change waits for it, then deletes it with their other
 * posts for friends (`forgetPostsForFriends()`), or came first, and this
 * finds nobody here is a friend of theirs.
 */
export async function lockBefriendedHere(
  manager: EntityManager,
  remoteId: string,
): Promise<boolean> {
  await manager.query('SELECT id FROM actors WHERE id = $1 FOR SHARE', [
    remoteId,
  ]);
  return befriendedHere(manager, remoteId);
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
 * so does a post for their friends that comes meanwhile, or one an edit
 * makes for them (RemotePosts, `lockBefriendedHere()`), which then finds
 * nobody here is a friend of theirs and isn't kept;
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
