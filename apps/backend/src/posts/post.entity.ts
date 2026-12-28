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
import { Media } from '../media/media.entity.js';
import { Sticker } from '../stickers/sticker.entity.js';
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
// Without comments: walls, their counts, the feed.
@Index('posts_wall_actor_id_id_top_level_idx', { synchronize: false })
// Trigrams, for search.
@Index('posts_content_source_trgm_idx', { synchronize: false })
@Index('posts_author_actor_id_idx', ['authorActorId'])
@Index('posts_reply_to_post_id_id_idx', { synchronize: false })
@Check(
  'posts_reply_or_share_check',
  `"reply_to_post_id" IS NULL OR "shared_post_id" IS NULL`,
)
@Check(
  'posts_posted_by_check',
  `"posted_by_actor_id" IS NULL OR "posted_by_actor_id" <> "author_actor_id"`,
)
@Index('posts_posted_by_actor_id_idx', ['postedByActorId'])
@Index('posts_reply_to_comment_id_idx', ['replyToCommentId'])
export class Post {
  @Index('posts_sticker_idx')
  @Column('uuid', { name: 'sticker_id', nullable: true })
  stickerId?: string | null;
  @ManyToOne(() => Sticker, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({
    name: 'sticker_id',
    foreignKeyConstraintName: 'posts_sticker_id_fkey',
  })
  sticker?: Sticker | null;

  /** The copy of a sticker from a pack on another server; never with `stickerId`. */
  @Index('posts_sticker_media_id_idx')
  @Column('uuid', { name: 'sticker_media_id', nullable: true })
  stickerMediaId?: string | null;
  @ManyToOne(() => Media, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({
    name: 'sticker_media_id',
    foreignKeyConstraintName: 'posts_sticker_media_id_fkey',
  })
  stickerMedia?: Media | null;

  /** UUIDv7: its order is the walls' order, and the pagination cursor. */
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'posts_pkey',
    default: () => 'uuidv7()',
  })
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

  /**
   * The person who wrote it when its author isn't them: a persona of
   * theirs, or the group they moderate. Never shown to whoever may not
   * know it (`writtenBy`), nor sent to other servers. Null for what people
   * write as themselves, and once that person's account is gone.
   */
  @Column('uuid', { name: 'posted_by_actor_id', nullable: true })
  postedByActorId: string | null;

  @ManyToOne(() => Actor, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'posted_by_actor_id',
    foreignKeyConstraintName: 'posts_posted_by_actor_id_fkey',
  })
  postedBy?: Actor;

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

  /**
   * For a copy of what someone here wrote in a group of another server,
   * forgotten since (`deletedAt` set, RemoteGroupMemberships.forget()):
   * their words (empty for none), to bring it back with. Null once it is
   * back, and for one that was deleted.
   */
  @Column('text', { name: 'forgotten_source', nullable: true })
  forgottenSource?: string | null;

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

  /**
   * For a comment that answers another, that comment, under the same post.
   * One deleted since keeps its row, so whoever reads this checks that it
   * is still there.
   */
  @Column('uuid', { name: 'reply_to_comment_id', nullable: true })
  replyToCommentId?: string | null;

  @ManyToOne(() => Post, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'reply_to_comment_id',
    foreignKeyConstraintName: 'posts_reply_to_comment_id_fkey',
  })
  replyToComment?: Post | null;

  /**
   * The post this one shares, with its own words (or none) above it. No
   * foreign key: once that post's row is gone (its author's account was
   * removed), this one still names it, and stays a share, of a post no one
   * can see; cleared, it would pass for a post of its own.
   */
  @Column('uuid', { name: 'shared_post_id', nullable: true })
  sharedPostId: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column('timestamptz', { name: 'edited_at', nullable: true })
  editedAt: Date | null;

  @Column('timestamptz', { name: 'deleted_at', nullable: true })
  deletedAt: Date | null;
}
