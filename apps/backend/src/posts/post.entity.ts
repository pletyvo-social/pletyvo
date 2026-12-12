import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import type { PostVisibility } from './post-options.js';

/**
 * A post on a wall: a person's or a group's; or a comment, a post that
 * replies to one (`replyToPostId`) and sits on the same wall with the same
 * visibility. Deleting one keeps the row (empty, with deleted_at) so its
 * federated id can still answer as gone.
 */
@Entity('posts')
@Unique('posts_uri_key', ['uri'])
@Check(
  'posts_visibility_check',
  `"visibility" IN ('public', 'followers', 'wall_only')`,
)
@Index('posts_wall_actor_id_id_idx', { synchronize: false })
@Index('posts_author_actor_id_idx', ['authorActorId'])
@Index('posts_reply_to_post_id_id_idx', { synchronize: false })
@Index('posts_shared_post_id_idx', { synchronize: false })
@Check(
  'posts_reply_or_share_check',
  `"reply_to_post_id" IS NULL OR "shared_post_id" IS NULL`,
)
export class Post {
  /** UUIDv7: its order is the walls' order, and the pagination cursor. */
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'posts_pkey' })
  id: string;

  /** The ActivityPub id: `InstanceUrls.post(id)` for posts made here. */
  @Column('text')
  uri: string;

  @Column('uuid', { name: 'author_actor_id' })
  authorActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'author_actor_id',
    foreignKeyConstraintName: 'posts_author_actor_id_fkey',
  })
  author?: Actor;

  /** Whose wall: a person, or a group. */
  @Column('uuid', { name: 'wall_actor_id' })
  wallActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'wall_actor_id',
    foreignKeyConstraintName: 'posts_wall_actor_id_fkey',
  })
  wall?: Actor;

  /** The text as written (normalized plain text). Null for remote posts that send none. */
  @Column('text', { name: 'content_source', nullable: true })
  contentSource: string | null;

  /** HTML for display and federation, rendered here from the source. */
  @Column('text', { name: 'content_html' })
  contentHtml: string;

  @Column('text', { default: 'public' })
  visibility: PostVisibility;

  /** For a comment, the post it is under; null for a post. */
  @Column('uuid', { name: 'reply_to_post_id', nullable: true })
  replyToPostId: string | null;

  @ManyToOne(() => Post, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'reply_to_post_id',
    foreignKeyConstraintName: 'posts_reply_to_post_id_fkey',
  })
  replyTo?: Post;

  /** The post this one shares, with its own words (or none) above it. */
  @Column('uuid', { name: 'shared_post_id', nullable: true })
  sharedPostId: string | null;

  @ManyToOne(() => Post, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'shared_post_id',
    foreignKeyConstraintName: 'posts_shared_post_id_fkey',
  })
  sharedPost?: Post;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column('timestamptz', { name: 'edited_at', nullable: true })
  editedAt: Date | null;

  @Column('timestamptz', { name: 'deleted_at', nullable: true })
  deletedAt: Date | null;
}
