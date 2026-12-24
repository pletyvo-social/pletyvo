import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { Media } from '../media/media.entity.js';

/** The copy here of a sticker of a group on another server (RemoteGroupStickers). */
@Entity('remote_stickers')
export class RemoteSticker {
  @PrimaryColumn('uuid', {
    name: 'group_actor_id',
    primaryKeyConstraintName: 'remote_stickers_pkey',
  })
  groupActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'group_actor_id',
    foreignKeyConstraintName: 'remote_stickers_group_actor_id_fkey',
  })
  group?: Actor;

  /** Its id on the group's server, which posts there name it by. */
  @PrimaryColumn('uuid', {
    name: 'sticker_id',
    primaryKeyConstraintName: 'remote_stickers_pkey',
  })
  stickerId: string;

  @Index('remote_stickers_media_id_idx')
  @Column('uuid', { name: 'media_id' })
  mediaId: string;

  @ManyToOne(() => Media, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'media_id',
    foreignKeyConstraintName: 'remote_stickers_media_id_fkey',
  })
  media?: Media;
}
