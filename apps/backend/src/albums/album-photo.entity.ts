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
} from 'typeorm';
import { Media } from '../media/media.entity.js';
import { PhotoAlbum } from './photo-album.entity.js';

/**
 * A photo in an album: one of the owner's `post_image` uploads, in one album
 * only. Taken out, it is attached nowhere and the media cleanup deletes it.
 * In an album of another server, a copy of its picture there (`sourceId`).
 */
@Entity('album_photos')
@Unique('album_photos_album_source_key', ['albumId', 'sourceId'])
@Check('album_photos_caption_check', `char_length("caption") BETWEEN 1 AND 500`)
@Index('album_photos_album_id_added_at_idx', ['albumId', 'addedAt'])
export class AlbumPhoto {
  @PrimaryColumn('uuid', {
    name: 'media_id',
    primaryKeyConstraintName: 'album_photos_pkey',
  })
  mediaId: string;

  @ManyToOne(() => Media, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'media_id',
    foreignKeyConstraintName: 'album_photos_media_id_fkey',
  })
  media?: Media;

  @Column('uuid', { name: 'album_id' })
  albumId: string;

  @ManyToOne(() => PhotoAlbum, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'album_id',
    foreignKeyConstraintName: 'album_photos_album_id_fkey',
  })
  album?: PhotoAlbum;

  @Column('text', { nullable: true })
  caption: string | null;

  /** In an album of another server: the id of its picture (media) there; null here. */
  @Column('uuid', { name: 'source_id', nullable: true })
  sourceId: string | null;

  @CreateDateColumn({ name: 'added_at', type: 'timestamptz' })
  addedAt: Date;
}
