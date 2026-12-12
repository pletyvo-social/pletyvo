import { type EntityManager, IsNull } from 'typeorm';
import { Post } from './post.entity.js';

/**
 * Holds a post, or a comment and its post, as live until the transaction
 * ends (the post first, in the order its deletion takes them), and says
 * whether they still are. What the transaction writes about it next, such
 * as a like, then can't outlive a deletion that started after it was read:
 * the deletion waits and removes it with the rest, or it went first and
 * this is false. Shared row locks, so likes and comments don't wait for
 * each other.
 */
export async function lockLivePostOrComment(
  manager: EntityManager,
  post: { id: string; replyToPostId: string | null },
): Promise<boolean> {
  const ids = post.replyToPostId ? [post.replyToPostId, post.id] : [post.id];
  for (const id of ids) {
    const live = await manager
      .createQueryBuilder(Post, 'post')
      .select('post.id')
      .where({ id, deletedAt: IsNull() })
      .setLock('pessimistic_read')
      .getOne();
    if (!live) return false;
  }
  return true;
}
