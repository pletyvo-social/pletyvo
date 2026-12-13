import {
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

/** Someone, here or on another server, likes a post or a comment. */
@Entity('post_likes')
@Unique('post_likes_uri_key', ['uri'])
@Index('post_likes_actor_id_idx', ['actorId'])
export class PostLike {
  @PrimaryColumn('uuid', {
    name: 'post_id',
    primaryKeyConstraintName: 'post_likes_pkey',
  })
  postId: string;

  @ManyToOne(() => Post, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'post_id',
    foreignKeyConstraintName: 'post_likes_post_id_fkey',
  })
  post?: Post;

  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'post_likes_pkey',
  })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'post_likes_actor_id_fkey',
  })
  actor?: Actor;

  /**
   * The Like activity's id, when it came from another server, or went to
   * one (a local person's like of a post or comment written there).
   */
  @Column('text', { nullable: true })
  uri: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
