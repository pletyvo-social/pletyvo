import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import type { MediaKind } from './media-options.js';

/**
 * A picture, or a video (then with its poster's variants): uploaded here (stored under `storage_key`, in every variant) or,
 * later, another server's (`remote_url`). Uploads nobody attached within a
 * day are deleted (`MediaCleanup`).
 */
@Entity('media')
@Check(
  'media_kind_check',
  `"kind" IN ('avatar', 'cover', 'post_image', 'sticker', 'post_video')`,
)
@Check(
  'media_storage_check',
  `("storage_key" IS NULL) <> ("remote_url" IS NULL)`,
)
@Check(
  'media_duration_check',
  `("kind" = 'post_video') = ("duration_ms" IS NOT NULL)`,
)
@Check('media_alt_text_check', `char_length("alt_text") <= 1500`)
@Index('media_owner_actor_id_idx', ['ownerActorId'])
// Local uploads by age, for the cleanup.
@Index('media_created_at_idx', { synchronize: false })
export class Media {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'media_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  /** Who uploaded it; only they can attach it. */
  @Column('uuid', { name: 'owner_actor_id' })
  ownerActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'owner_actor_id',
    foreignKeyConstraintName: 'media_owner_actor_id_fkey',
  })
  owner?: Actor;

  @Column('text')
  kind: MediaKind;

  /** Of the stored files: `image/webp` for pictures, `video/mp4` for videos. */
  @Column('text')
  mime: string;

  /** Of the `full` variant. */
  @Column('integer')
  width: number;

  @Column('integer')
  height: number;

  /** Bytes of the `full` variant, or of the video (which may pass 2 GiB). */
  @Column('bigint', {
    // `pg` gives a bigint as text.
    transformer: { from: Number, to: (value: number) => value },
  })
  size: number;

  /** How long a video is; null for a picture. */
  @Column('integer', { name: 'duration_ms', nullable: true })
  durationMs: number | null;

  /** A few dozen characters the web app draws a blurred placeholder from. */
  @Column('text', { nullable: true })
  blurhash: string | null;

  /** Describes the picture for people who can't see it. */
  @Column('text', { name: 'alt_text', nullable: true })
  altText: string | null;

  /** Where the variants are: `{storage_key}/{variant}.webp`. Null for remote media. */
  @Column('text', { name: 'storage_key', nullable: true })
  storageKey: string | null;

  /** Another server's copy (federation, later). Null for uploads. */
  @Column('text', { name: 'remote_url', nullable: true })
  remoteUrl: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
