import type { DataSource, SelectQueryBuilder } from 'typeorm';
import { PostMedia } from '../posts/post-media.entity.js';
import { Post } from '../posts/post.entity.js';
import { whereVisible } from '../posts/post-visibility.js';

/**
 * The pictures of `actorId`'s own posts (not comments) on their own wall
 * that the viewer may read (alias `pm` for post_media, `post` for the post): the photos
 * «З дописів» and part of the profile's photo count.
 */
export function postPhotos(
  db: DataSource,
  actorId: string,
  viewerActorId: string | null,
): SelectQueryBuilder<PostMedia> {
  const query = db
    .getRepository(PostMedia)
    .createQueryBuilder('pm')
    .innerJoin(Post, 'post', 'post.id = pm.postId')
    .where('post.authorActorId = :actorId', { actorId })
    .andWhere('post.wallActorId = :actorId')
    .andWhere('post.replyToPostId IS NULL');
  return whereVisible(query, 'post', viewerActorId);
}
