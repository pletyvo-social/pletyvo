import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { User } from '../users/user.entity.js';

/**
 * A pending post that was published, kept a week (PublishedDrafts): the
 * same draft sent again, as when the first answer was lost, isn't posted
 * twice.
 */
@Entity('published_drafts')
export class PublishedDraft {
  @PrimaryColumn('uuid', {
    name: 'user_id',
    primaryKeyConstraintName: 'published_drafts_pkey',
  })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'published_drafts_user_id_fkey',
  })
  user?: User;

  @PrimaryColumn('uuid', {
    name: 'draft_id',
    primaryKeyConstraintName: 'published_drafts_pkey',
  })
  draftId: string;

  /** The id and the wall of the PendingPost it was. */
  @Column('uuid', { name: 'pending_id' })
  pendingId: string;

  @Column('text')
  wall: string;

  @Index('published_drafts_created_at_idx')
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
