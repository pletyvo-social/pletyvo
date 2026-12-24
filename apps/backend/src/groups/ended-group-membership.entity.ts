import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';

/**
 * The newest membership of a person here in a group of another server that
 * is known to have ended, by its id there: news of it, or of an earlier
 * one, that comes late changes nothing (MembershipCopies).
 */
@Entity('ended_group_memberships')
@Index('ended_group_memberships_member_actor_id_idx', ['memberActorId'])
export class EndedGroupMembership {
  @PrimaryColumn('uuid', {
    name: 'group_actor_id',
    primaryKeyConstraintName: 'ended_group_memberships_pkey',
  })
  groupActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'group_actor_id',
    foreignKeyConstraintName: 'ended_group_memberships_group_actor_id_fkey',
  })
  groupActor?: Actor;

  @PrimaryColumn('uuid', {
    name: 'member_actor_id',
    primaryKeyConstraintName: 'ended_group_memberships_pkey',
  })
  memberActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'member_actor_id',
    foreignKeyConstraintName: 'ended_group_memberships_member_actor_id_fkey',
  })
  member?: Actor;

  @Column('uuid', { name: 'origin_id' })
  originId: string;
}
