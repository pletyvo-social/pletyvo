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
import type { BirthDateVisibility, ProfileLink } from './profile-options.js';

/**
 * What a person tells about themselves beyond the actor's name and summary
 * (those two live on `actors`, since they federate). One row per local person.
 */
@Entity('profiles')
@Check(
  'profiles_links_check',
  `jsonb_typeof("links") = 'array' AND jsonb_array_length("links") <= 4`,
)
@Check('profiles_location_check', `char_length("location") BETWEEN 1 AND 100`)
@Check('profiles_music_check', `char_length("music") BETWEEN 1 AND 500`)
@Check('profiles_quote_check', `char_length("quote") BETWEEN 1 AND 300`)
@Check(
  'profiles_birth_date_visibility_check',
  `"birth_date_visibility" IN ('only_me', 'signed_in', 'everyone')`,
)
export class Profile {
  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'profiles_pkey',
  })
  actorId: string;

  @OneToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'profiles_actor_id_fkey',
  })
  actor?: Actor;

  @Column('jsonb', { default: () => `'[]'` })
  links: ProfileLink[];

  /** A city or region, as the person writes it. */
  @Column('text', { nullable: true })
  location: string | null;

  /** `YYYY-MM-DD`. */
  @Column('date', { name: 'birth_date', nullable: true })
  birthDate: string | null;

  @Column('text', { name: 'birth_date_visibility', default: 'only_me' })
  birthDateVisibility: BirthDateVisibility;

  /** Favourite music, plain text with line breaks: the page's «music» block. */
  @Column('text', { nullable: true })
  music: string | null;

  /** A favourite quote, plain text with line breaks: the «quote» block. */
  @Column('text', { nullable: true })
  quote: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
