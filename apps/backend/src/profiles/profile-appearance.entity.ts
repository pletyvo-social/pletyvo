import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { Media } from '../media/media.entity.js';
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
// Whether a picture is attached anywhere, for the cleanup (partial: WHERE ... IS NOT NULL).
@Index('profile_appearance_avatar_media_id_idx', { synchronize: false })
@Index('profile_appearance_cover_media_id_idx', { synchronize: false })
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

  /** An `avatar` picture. */
  @Column('uuid', { name: 'avatar_media_id', nullable: true })
  avatarMediaId: string | null;

  @ManyToOne(() => Media, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'avatar_media_id',
    foreignKeyConstraintName: 'profile_appearance_avatar_media_id_fkey',
  })
  avatar?: Media;

  /** Remote actors: the address the avatar copy came from. */
  @Column('text', { name: 'avatar_source', nullable: true })
  avatarSource: string | null;

  /** A `cover` picture. */
  @Column('uuid', { name: 'cover_media_id', nullable: true })
  coverMediaId: string | null;

  @ManyToOne(() => Media, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'cover_media_id',
    foreignKeyConstraintName: 'profile_appearance_cover_media_id_fkey',
  })
  cover?: Media;

  /** Remote actors: the address the cover copy came from. */
  @Column('text', { name: 'cover_source', nullable: true })
  coverSource: string | null;

  /** Checked by `layoutSchema` on the way in. */
  @Column('jsonb', {
    default: () =>
      `'{"sections": ["about", "links", "groups", "music", "quote", "wall"]}'`,
  })
  layout: ProfileLayout;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
