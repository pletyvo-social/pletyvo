import {
  Check,
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import type { ProfileVisibility, WallPolicy } from './profile-options.js';

/** A person's privacy choices. The account's language stays on `users.locale`. */
@Entity('profile_settings')
@Check(
  'profile_settings_profile_visibility_check',
  `"profile_visibility" IN ('everyone', 'signed_in', 'friends')`,
)
@Check(
  'profile_settings_wall_policy_check',
  `"wall_policy" IN ('owner_only', 'signed_in', 'nobody_else')`,
)
export class ProfileSettings {
  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'profile_settings_pkey',
  })
  actorId: string;

  @OneToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'profile_settings_actor_id_fkey',
  })
  actor?: Actor;

  @Column('text', { name: 'profile_visibility', default: 'everyone' })
  profileVisibility: ProfileVisibility;

  @Column('text', { name: 'wall_policy', default: 'owner_only' })
  wallPolicy: WallPolicy;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
