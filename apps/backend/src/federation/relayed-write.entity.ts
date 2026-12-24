import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';

/**
 * A post or comment written in a group of another server, kept a week by
 * both servers (RelayedWrites): the writer's before it sends it, the
 * group's with what it stored.
 */
@Entity('relayed_writes')
export class RelayedWrite {
  /** Who wrote it: someone here, on their server; of another server, on the group's. */
  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'relayed_writes_pkey',
  })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'relayed_writes_actor_id_fkey',
  })
  actor?: Actor;

  /** What the writer's app names the draft by. */
  @PrimaryColumn('uuid', {
    name: 'draft_id',
    primaryKeyConstraintName: 'relayed_writes_pkey',
  })
  draftId: string;

  @Index('relayed_writes_group_actor_id_idx')
  @Column('uuid', { name: 'group_actor_id' })
  groupActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'group_actor_id',
    foreignKeyConstraintName: 'relayed_writes_group_actor_id_fkey',
  })
  group?: Actor;

  /** The post or comment it became; null on the writer's server until it knows. */
  @Index('relayed_writes_post_uri_idx')
  @Column('text', { name: 'post_uri', nullable: true })
  postUri: string | null;

  @Index('relayed_writes_created_at_idx')
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
