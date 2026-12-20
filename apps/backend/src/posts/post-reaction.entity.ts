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
import { Post } from './post.entity.js';

/**
 * Someone, here or on another server, reacts to a comment with one emoji.
 * One per person and comment: a new emoji replaces theirs.
 */
@Entity('post_reactions')
@Check('post_reactions_emoji_check', `octet_length(emoji) BETWEEN 1 AND 64`)
@Unique('post_reactions_uri_key', ['uri'])
@Index('post_reactions_actor_id_idx', ['actorId'])
// The counts of a comment's reactions, by emoji.
@Index('post_reactions_post_id_emoji_idx', ['postId', 'emoji'])
export class PostReaction {
  @PrimaryColumn('uuid', {
    name: 'post_id',
    primaryKeyConstraintName: 'post_reactions_pkey',
  })
  postId: string;

  @ManyToOne(() => Post, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'post_id',
    foreignKeyConstraintName: 'post_reactions_post_id_fkey',
  })
  post?: Post;

  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'post_reactions_pkey',
  })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'post_reactions_actor_id_fkey',
  })
  actor?: Actor;

  @Column('text')
  emoji: string;

  /**
   * The EmojiReact activity's id, when it came from another server, or
   * went to one (a local person's reaction to a comment written there).
   */
  @Column('text', { nullable: true })
  uri: string | null;

  /** When this emoji was given: a new one is a new time. */
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
