import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { Group } from '../groups/group.entity.js';
import type { PersonaOwnerVisibility } from './persona-options.js';

/**
 * What makes a local actor of type `persona` one: whose it is, and the one
 * group it writes in. Its name and bio are the actor's `display_name` and
 * `summary`, its avatar and colour a `profile_appearance` row, as for
 * anyone. Deleting it keeps the row and the actor, emptied, so what it
 * wrote stays, signed by no one.
 */
@Entity('personas')
@Check(
  'personas_owner_visible_to_check',
  `"owner_visible_to" IN ('members', 'moderators')`,
)
// One person's personas in a group: the list, and the limit.
@Index('personas_group_actor_id_owner_actor_id_idx', [
  'groupActorId',
  'ownerActorId',
])
@Index('personas_owner_actor_id_idx', ['ownerActorId'])
export class Persona {
  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'personas_pkey',
  })
  actorId: string;

  @OneToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'personas_actor_id_fkey',
  })
  actor?: Actor;

  /** The person who made it and writes as it. */
  @Column('uuid', { name: 'owner_actor_id' })
  ownerActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'owner_actor_id',
    foreignKeyConstraintName: 'personas_owner_actor_id_fkey',
  })
  owner?: Actor;

  /** The group it lives in, and writes in alone. */
  @Column('uuid', { name: 'group_actor_id' })
  groupActorId: string;

  @ManyToOne(() => Group, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'group_actor_id',
    referencedColumnName: 'actorId',
    foreignKeyConstraintName: 'personas_group_actor_id_fkey',
  })
  group?: Group;

  @Column('text', { name: 'owner_visible_to', default: 'moderators' })
  ownerVisibleTo: PersonaOwnerVisibility;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  /** Set: deleted for good; its actor keeps no name, bio or avatar. */
  @Column('timestamptz', { name: 'deleted_at', nullable: true })
  deletedAt: Date | null;
}
