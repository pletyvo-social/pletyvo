import {
  Entity,
  Column,
  PrimaryColumn,
  JoinColumn,
  ManyToOne,
  Index,
  Check,
  Unique,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { Media } from '../media/media.entity.js';
@Entity('sticker_packs')
@Check(
  'sticker_packs_visibility_check',
  `"visibility" IN ('public','friends','private','members')`,
)
@Index('sticker_packs_owner_idx', ['ownerActorId'])
export class StickerPack {
  @PrimaryColumn('uuid', {
    name: 'id',
    primaryKeyConstraintName: 'sticker_packs_pkey',
    default: () => 'uuidv7()',
  })
  id: string;
  @Column('uuid', { name: 'owner_actor_id' }) ownerActorId: string;
  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'owner_actor_id',
    foreignKeyConstraintName: 'sticker_packs_owner_actor_id_fkey',
  })
  ownerActor?: Actor;
  @Column('text', { name: 'name' }) name: string;
  @Column('text', { name: 'visibility' }) visibility: string;
  @Column('timestamptz', { name: 'created_at', default: () => 'now()' })
  createdAt: Date;
  @Column('timestamptz', { name: 'updated_at', default: () => 'now()' })
  updatedAt: Date;
  @Column('timestamptz', { name: 'deleted_at', nullable: true })
  deletedAt: Date | null;
}
@Entity('stickers')
@Unique('stickers_media_key', ['mediaId'])
@Index('stickers_pack_idx', ['packId'])
export class Sticker {
  @PrimaryColumn('uuid', {
    name: 'id',
    primaryKeyConstraintName: 'stickers_pkey',
    default: () => 'uuidv7()',
  })
  id: string;
  @Column('uuid', { name: 'pack_id' }) packId: string;
  @ManyToOne(() => StickerPack, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'pack_id',
    foreignKeyConstraintName: 'stickers_pack_id_fkey',
  })
  pack?: StickerPack;
  @Column('uuid', { name: 'media_id' }) mediaId: string;
  @ManyToOne(() => Media, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'media_id',
    foreignKeyConstraintName: 'stickers_media_id_fkey',
  })
  media?: Media;
  @Column('integer', { name: 'position' }) position: number;
  @Column('text', { name: 'caption', nullable: true }) caption: string | null;
  @Column('timestamptz', { name: 'created_at', default: () => 'now()' })
  createdAt: Date;
  @Column('timestamptz', { name: 'removed_at', nullable: true })
  removedAt: Date | null;
}
@Entity('sticker_collections')
@Index('sticker_collections_pack_idx', ['packId'])
export class StickerCollection {
  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'sticker_collections_pkey',
  })
  actorId: string;
  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'sticker_collections_actor_id_fkey',
  })
  actor?: Actor;
  @PrimaryColumn('uuid', {
    name: 'pack_id',
    primaryKeyConstraintName: 'sticker_collections_pkey',
  })
  packId: string;
  @ManyToOne(() => StickerPack, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'pack_id',
    foreignKeyConstraintName: 'sticker_collections_pack_id_fkey',
  })
  pack?: StickerPack;
  @Column('integer', { name: 'position' }) position: number;
  @Column('timestamptz', { name: 'added_at', default: () => 'now()' })
  addedAt: Date;
}
