import {
  Check,
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { Post } from './post.entity.js';

/** Up to ten pictures of a post, in order. */
@Entity('post_media')
@Unique('post_media_post_id_media_id_key', ['postId', 'mediaId'])
@Check('post_media_position_check', `"position" BETWEEN 0 AND 9`)
export class PostMedia {
  @PrimaryColumn('uuid', {
    name: 'post_id',
    primaryKeyConstraintName: 'post_media_pkey',
  })
  postId: string;

  @PrimaryColumn('smallint', { primaryKeyConstraintName: 'post_media_pkey' })
  position: number;

  @ManyToOne(() => Post, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'post_id',
    foreignKeyConstraintName: 'post_media_post_id_fkey',
  })
  post?: Post;

  /** References `media` once it exists (stage 6). */
  @Column('uuid', { name: 'media_id' })
  mediaId: string;
}
