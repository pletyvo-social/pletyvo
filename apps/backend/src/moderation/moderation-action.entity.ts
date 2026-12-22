import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';

/** What an administrator did; later migrations add more. */
export const MODERATION_ACTIONS = [
  'block',
  'unblock',
  'ban',
  'unban',
  'verify',
  'unverify',
  'takedown_sticker_pack',
  'takedown_sticker',
] as const;
export type ModerationActionType = (typeof MODERATION_ACTIONS)[number];

/**
 * One thing an administrator did, kept as a log: written in the same
 * transaction as the change, never read to decide anything (the state is
 * on `users` and `actors`). Points at an actor, so groups fit later.
 */
@Entity('moderation_actions')
@Check(
  'moderation_actions_action_check',
  `"action" IN ('block', 'unblock', 'ban', 'unban', 'verify', 'unverify','takedown_sticker_pack','takedown_sticker')`,
)
@Check(
  'moderation_actions_block_check',
  `"action" <> 'block' OR ("reason" IS NOT NULL AND "ends_at" IS NOT NULL)`,
)
// A target's history, newest last (Postgres reads it backwards as well).
@Index('moderation_actions_target_created_idx', ['targetActorId', 'createdAt'])
// For the foreign key.
@Index('moderation_actions_moderator_actor_id_idx', ['moderatorActorId'])
export class ModerationAction {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'moderation_actions_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('text')
  action: ModerationActionType;

  /** A local person now; a group later. */
  @Column('uuid', { name: 'target_actor_id' })
  targetActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'target_actor_id',
    foreignKeyConstraintName: 'moderation_actions_target_actor_id_fkey',
  })
  target?: Actor;

  /** The administrator's person actor; null once it is gone. */
  @Column('uuid', { name: 'moderator_actor_id', nullable: true })
  moderatorActorId: string | null;

  @ManyToOne(() => Actor, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'moderator_actor_id',
    foreignKeyConstraintName: 'moderation_actions_moderator_actor_id_fkey',
  })
  moderator?: Actor | null;

  /** A block's reason, as the person read it. */
  @Column('text', { nullable: true })
  reason: string | null;

  /** When a block ends. */
  @Column('timestamptz', { name: 'ends_at', nullable: true })
  endsAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
