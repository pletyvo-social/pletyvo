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
import type { Accent, CoverPattern, ProfileLayout } from './profile-options.js';

/**
 * How an actor's page looks: choices from fixed lists only, never CSS or
 * HTML from the user. Groups get a row too.
 */
@Entity('profile_appearance')
@Check(
  'profile_appearance_accent_check',
  `"accent" IN ('sand', 'oak', 'grey_wood', 'beige')`,
)
@Check(
  'profile_appearance_cover_pattern_check',
  `"cover_pattern" IN ('weave', 'stripes', 'none')`,
)
@Check('profile_appearance_layout_check', `jsonb_typeof("layout") = 'object'`)
export class ProfileAppearance {
  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'profile_appearance_pkey',
  })
  actorId: string;

  @OneToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'profile_appearance_actor_id_fkey',
  })
  actor?: Actor;

  @Column('text', { default: 'sand' })
  accent: Accent;

  @Column('text', { name: 'cover_pattern', default: 'weave' })
  coverPattern: CoverPattern;

  /** References `media` once it exists (stage 6). */
  @Column('uuid', { name: 'avatar_media_id', nullable: true })
  avatarMediaId: string | null;

  /** References `media` once it exists (stage 6). */
  @Column('uuid', { name: 'cover_media_id', nullable: true })
  coverMediaId: string | null;

  /** Checked by `layoutSchema` on the way in. */
  @Column('jsonb', {
    default: () => `'{"sections": ["about", "links", "groups", "wall"]}'`,
  })
  layout: ProfileLayout;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
