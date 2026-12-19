import {
  Check,
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { Media } from '../media/media.entity.js';
import type { Accent, CoverPattern } from '../profiles/profile-options.js';
import type { GroupPostPolicy, JoinPolicy } from './group-options.js';

/**
 * A small card of a group on another Pletyvo server that people here are
 * in, for their lists (RemoteGroupsService), refreshed from what its server
 * answers. Its name and description are its actor's; its pictures, copies
 * here. Its server decides everything else.
 */
@Entity('remote_groups')
@Check(
  'remote_groups_join_policy_check',
  `"join_policy" IN ('open', 'request', 'invite')`,
)
@Check(
  'remote_groups_post_policy_check',
  `"post_policy" IN ('members', 'admins')`,
)
@Check('remote_groups_members_check', `"members" >= 0`)
export class RemoteGroup {
  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'remote_groups_pkey',
  })
  actorId: string;

  @OneToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'remote_groups_actor_id_fkey',
  })
  actor?: Actor;

  @Column('text', { nullable: true })
  rules: string | null;

  @Column('text', { array: true, default: () => `'{}'` })
  topics: string[];

  @Column('text', { name: 'join_policy' })
  joinPolicy: JoinPolicy;

  @Column('text', { name: 'post_policy' })
  postPolicy: GroupPostPolicy;

  @Column('text')
  accent: Accent;

  @Column('text', { name: 'cover_pattern' })
  coverPattern: CoverPattern;

  @Column('uuid', { name: 'avatar_media_id', nullable: true })
  avatarMediaId: string | null;

  @ManyToOne(() => Media, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'avatar_media_id',
    foreignKeyConstraintName: 'remote_groups_avatar_media_id_fkey',
  })
  avatar?: Media;

  @Column('uuid', { name: 'cover_media_id', nullable: true })
  coverMediaId: string | null;

  @ManyToOne(() => Media, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'cover_media_id',
    foreignKeyConstraintName: 'remote_groups_cover_media_id_fkey',
  })
  cover?: Media;

  /** Where the avatar's copy came from: copied again only when it changes there. */
  @Column('text', { name: 'avatar_source', nullable: true })
  avatarSource: string | null;

  @Column('text', { name: 'cover_source', nullable: true })
  coverSource: string | null;

  /** Its active members, as its server last counted them. */
  @Column('integer', { default: 0 })
  members: number;

  @Column('timestamptz', { name: 'refreshed_at' })
  refreshedAt: Date;
}
