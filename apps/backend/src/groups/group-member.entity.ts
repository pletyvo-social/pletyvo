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
  UpdateDateColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import type { GroupRole, MemberStatus } from './group-options.js';

/**
 * Someone's standing with a group: a member, a request, an invitation or a
 * ban. Points at an actor, not an account, so a remote person (or later a
 * persona inside the group) is a member the same way.
 */
@Entity('group_members')
@Unique('group_members_group_actor_id_member_actor_id_key', [
  'groupActorId',
  'memberActorId',
])
@Check(
  'group_members_role_check',
  `"role" IN ('member', 'moderator', 'admin', 'owner')`,
)
@Check(
  'group_members_origin_role_check',
  `"origin_role" IN ('member', 'moderator', 'admin', 'owner')`,
)
@Check(
  'group_members_status_check',
  `"status" IN ('active', 'pending', 'invited', 'banned')`,
)
// Only active members hold a role above member, and every one has joined.
@Check('group_members_active_check', `"status" = 'active' OR "role" = 'member'`)
@Check(
  'group_members_joined_at_check',
  `"status" <> 'active' OR "joined_at" IS NOT NULL`,
)
// A group's members by status, in the order they came: the member lists.
@Index('group_members_group_actor_id_status_id_idx', [
  'groupActorId',
  'status',
  'id',
])
// A person's groups: the feed, their group list and counts.
@Index('group_members_member_actor_id_status_idx', ['memberActorId', 'status'])
export class GroupMember {
  /** UUIDv7: the member lists' order, and their cursor. */
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'group_members_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('uuid', { name: 'group_actor_id' })
  groupActorId: string;

  /**
   * The group's actor: a group here, or one on another Pletyvo server whose
   * members here this server keeps its copy of the membership for
   * (RemoteGroupMemberships).
   */
  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'group_actor_id',
    foreignKeyConstraintName: 'group_members_group_actor_id_fkey',
  })
  groupActor?: Actor;

  @Column('uuid', { name: 'member_actor_id' })
  memberActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'member_actor_id',
    foreignKeyConstraintName: 'group_members_member_actor_id_fkey',
  })
  member?: Actor;

  @Column('text', { default: 'member' })
  role: GroupRole;

  @Column('text')
  status: MemberStatus;

  /** When they became an active member. */
  @Column('timestamptz', { name: 'joined_at', nullable: true })
  joinedAt: Date | null;

  /**
   * For a copy of a membership in a group of another server: its id there
   * (MembershipCopies). Null for a group here, and until its server says.
   */
  @Column('uuid', { name: 'origin_id', nullable: true })
  originId: string | null;

  /**
   * For such a copy: the role the person has there, to show it (`role` stays
   * `member`, so no rule here goes by it). Null for a group here.
   */
  @Column('text', { name: 'origin_role', nullable: true })
  originRole: GroupRole | null;

  /**
   * How often its status or role changed, so other servers can tell older
   * news of it from newer; for a copy, as the group's server counts.
   */
  @Column('integer', { default: 0 })
  revision: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
