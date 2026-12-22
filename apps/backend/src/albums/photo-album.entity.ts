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
import { Media } from '../media/media.entity.js';

/**
 * A person's photo album. Its photos are their uploads (`album_photos`);
 * whoever may see the profile may see its albums. One of a person of
 * another Pletyvo server is kept as their server lists it (`sourceId`,
 * RemotePeopleService), and shown only when it lists it.
 */
@Entity('photo_albums')
@Check('photo_albums_title_check', `char_length("title") BETWEEN 1 AND 100`)
@Check(
  'photo_albums_description_check',
  `char_length("description") BETWEEN 1 AND 500`,
)
@Index('photo_albums_owner_actor_id_idx', ['ownerActorId'])
// For the foreign key: deleting a picture looks for albums it covers.
@Index('photo_albums_cover_media_id_idx', ['coverMediaId'])
@Unique('photo_albums_owner_source_key', ['ownerActorId', 'sourceId'])
export class PhotoAlbum {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'photo_albums_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('uuid', { name: 'owner_actor_id' })
  ownerActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'owner_actor_id',
    foreignKeyConstraintName: 'photo_albums_owner_actor_id_fkey',
  })
  owner?: Actor;

  @Column('text')
  title: string;

  @Column('text', { nullable: true })
  description: string | null;

  /** The photo shown for the album; null: its newest. */
  @Column('uuid', { name: 'cover_media_id', nullable: true })
  coverMediaId: string | null;

  @ManyToOne(() => Media, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'cover_media_id',
    foreignKeyConstraintName: 'photo_albums_cover_media_id_fkey',
  })
  cover?: Media;

  /** Its id on its owner's server, for one of another server; null here. */
  @Column('uuid', { name: 'source_id', nullable: true })
  sourceId: string | null;

  /**
   * For one of another server: the address of the picture its cover was
   * copied from (`coverMediaId`), so it is copied again only when it
   * changes there.
   */
  @Column('text', { name: 'cover_source', nullable: true })
  coverSource: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  /** Changed when the album or its photos change. */
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
