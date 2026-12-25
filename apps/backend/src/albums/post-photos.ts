import type { DataSource, SelectQueryBuilder } from 'typeorm';
import { Media } from '../media/media.entity.js';
import { PostMedia } from '../posts/post-media.entity.js';
import { Post } from '../posts/post.entity.js';
import type { Viewer } from '../common/viewer.js';
import { whereShownElsewhere, whereVisible } from '../posts/post-visibility.js';

/**
 * The pictures of `actorId`'s own posts (not comments) on their own wall
 * that the viewer may read (alias `pm` for post_media, `post` for the post): the photos
 * «З дописів» and part of the profile's photo count. For someone of
 * another server, not those of posts that stay on the wall here.
 */
export function postPhotos(
  db: DataSource,
  actorId: string,
  viewer: Viewer | null,
): SelectQueryBuilder<PostMedia> {
  const query = db
    .getRepository(PostMedia)
    .createQueryBuilder('pm')
    .innerJoin(Post, 'post', 'post.id = pm.postId')
    // Videos aren't photos.
    .innerJoin(
      Media,
      'picture',
      "picture.id = pm.mediaId AND picture.kind = 'post_image'",
    )
    .where('post.authorActorId = :actorId', { actorId })
    .andWhere('post.wallActorId = :actorId')
    .andWhere('post.replyToPostId IS NULL');
  return whereShownElsewhere(
    whereVisible(query, 'post', viewer?.actorId ?? null),
    'post',
    viewer,
  );
}
