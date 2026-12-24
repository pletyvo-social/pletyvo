import { type EntityManager, IsNull } from 'typeorm';
import { lockLivePostOrComment } from './live-post-lock.js';
import { PostLike } from './post-like.entity.js';
import { PostMedia } from './post-media.entity.js';
import { PostReaction } from './post-reaction.entity.js';
import { Post } from './post.entity.js';

/**
 * The ids of post `:id` and of its comments not deleted yet; a deleted one
 * lost its pictures and likes then. Written so that both lookups use an
 * index (`posts_reply_to_post_id_id_idx` is for live comments): an `OR`
 * with the subquery made Postgres read all of `post_media` and `post_likes`.
 */
const ITSELF_AND_LIVE_COMMENTS = `SELECT CAST(:id AS uuid) UNION ALL SELECT "id" FROM "posts" WHERE "reply_to_post_id" = :id AND "deleted_at" IS NULL`;

/**
 * Deletes a post or a comment for good, in the caller's transaction: what
 * was written goes, with its pictures, its likes and reactions and, for a
 * post, its comments with their pictures, likes and reactions. The row stays, empty, so the post's address
 * can tell other servers it's gone. Of concurrent deletions, one empties
 * the row; the others find nothing. False when there was nothing left to
 * delete: it was deleted already, or, for a comment, its post was.
 */
export async function deletePost(
  manager: EntityManager,
  post: Pick<Post, 'id' | 'replyToPostId'>,
): Promise<boolean> {
  const { id } = post;
  // A comment's post first, as the post's deletion takes them: it
  // clears the comment's likes, then the comment, and would otherwise
  // wait for this one while this waits for those likes. Deleted
  // meanwhile, its comments went with it: nothing is left to delete.
  if (
    post.replyToPostId &&
    !(await lockLivePostOrComment(manager, {
      id: post.replyToPostId,
      replyToPostId: null,
    }))
  ) {
    return false;
  }
  const { affected } = await manager.update(
    Post,
    { id, deletedAt: IsNull() },
    {
      stickerId: null,
      stickerMediaId: null,
      contentSource: '',
      contentHtml: '',
      deletedAt: () => 'now()',
    },
  );
  if (!affected) return false;
  // Its pictures and its comments' are in no post now: the media cleanup
  // deletes them.
  await manager
    .createQueryBuilder()
    .delete()
    .from(PostMedia)
    .where(`post_id IN (${ITSELF_AND_LIVE_COMMENTS})`, { id })
    .execute();
  // What was liked is gone; so are the likes, the comments' too.
  await manager
    .createQueryBuilder()
    .delete()
    .from(PostLike)
    .where(`post_id IN (${ITSELF_AND_LIVE_COMMENTS})`, { id })
    .execute();
  // And the reactions to the comments (or to this comment).
  await manager
    .createQueryBuilder()
    .delete()
    .from(PostReaction)
    .where(`post_id IN (${ITSELF_AND_LIVE_COMMENTS})`, { id })
    .execute();
  // Its comments go with it. Comments written meanwhile waited for the
  // post's row (lockLivePost), so this sees them too.
  await manager.update(
    Post,
    { replyToPostId: id, deletedAt: IsNull() },
    {
      stickerId: null,
      stickerMediaId: null,
      contentSource: '',
      contentHtml: '',
      deletedAt: () => 'now()',
    },
  );
  return true;
}
