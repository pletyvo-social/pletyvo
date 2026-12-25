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
import { User } from '../users/user.entity.js';
import type { PendingInput } from './post.schemas.js';

/** A photo or a video of a pending post. */
export interface PendingFile {
  /** Where its upload waits (UploadsService). */
  path: string;
  altText: string | null;
  /** The media made of it, once it is processed. */
  mediaId?: string;
}

/**
 * A post whose photos and videos are still being processed: seen by its
 * author alone. It is no post yet and not among them, so nothing that reads
 * posts has to leave it out. Once its files are done it becomes one
 * (PostsService.createOnWall) and this row goes, in one transaction.
 */
@Entity('pending_posts')
@Unique('pending_posts_user_id_draft_id_key', ['userId', 'draftId'])
export class PendingPost {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'pending_posts_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('uuid', { name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'pending_posts_user_id_fkey',
  })
  user?: User;

  /** The app's id of the draft: one sent again is taken once. */
  @Column('uuid', { name: 'draft_id' })
  draftId: string;

  /** The name of the wall it is for: a username, a slug, or a group's address on another server. */
  @Column('text')
  wall: string;

  /** The rest of what the author sent, as `createOnWall()` takes it. */
  @Column('jsonb')
  input: PendingInput;

  @Column('jsonb')
  files: PendingFile[];

  /** How many times the worker started on it. */
  @Column('smallint', { default: 0 })
  attempts: number;

  /**
   * When it was first sent to its group's server, for a wall there. It may
   * be published there from then on, so it can't be taken back.
   */
  @Column('timestamptz', { name: 'sent_at', nullable: true })
  sentAt: Date | null;

  @Index('pending_posts_created_at_idx')
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
