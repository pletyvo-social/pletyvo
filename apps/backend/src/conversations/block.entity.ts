import {
  Check,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';

/**
 * A person of this server blocked someone. In this version it stops
 * messages only: posts, comments and friend requests are untouched. The
 * blocked person is not told.
 */
@Entity('blocks')
@Check('blocks_self_check', `"blocker_actor_id" <> "blocked_actor_id"`)
// For the foreign key, and "did this person block me".
@Index('blocks_blocked_actor_id_idx', ['blockedActorId'])
export class Block {
  @PrimaryColumn('uuid', {
    name: 'blocker_actor_id',
    primaryKeyConstraintName: 'blocks_pkey',
  })
  blockerActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'blocker_actor_id',
    foreignKeyConstraintName: 'blocks_blocker_actor_id_fkey',
  })
  blocker?: Actor;

  @PrimaryColumn('uuid', {
    name: 'blocked_actor_id',
    primaryKeyConstraintName: 'blocks_pkey',
  })
  blockedActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'blocked_actor_id',
    foreignKeyConstraintName: 'blocks_blocked_actor_id_fkey',
  })
  blocked?: Actor;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
