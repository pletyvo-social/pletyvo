import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import type { GroupStanding } from './group-chat-notice.js';
import type { RemoteInvite, RemoteProfile } from './group-chat-wire.js';

/**
 * Someone of this server in a group chat of another one, or invited to it:
 * where they stand there, as that server last said. The chat itself, who
 * is in it and what is written, is that server's, and is asked of it.
 */
@Entity('remote_group_chats')
@Index('remote_group_chats_owner_id_idx', ['ownerId'])
export class RemoteGroupChat {
  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'remote_group_chats_pkey',
  })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'remote_group_chats_actor_id_fkey',
  })
  actor?: Actor;

  /** The chat's id on its server, which is its id here too. */
  @PrimaryColumn('uuid', {
    name: 'chat_id',
    primaryKeyConstraintName: 'remote_group_chats_pkey',
  })
  chatId: string;

  /** Whose word this is: nobody else's about the chat is taken. */
  @Column('uuid', { name: 'owner_id' })
  ownerId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'owner_id',
    foreignKeyConstraintName: 'remote_group_chats_owner_id_fkey',
  })
  owner?: Actor;

  @Column('uuid', { name: 'group_id' })
  groupId: string;

  @Column('jsonb')
  standing: GroupStanding;

  /** While they are invited: the owner's signed word, and the name sealed to them. */
  @Column('jsonb', { nullable: true })
  invite: RemoteInvite | null;

  /** The encrypted name and picture they last read, for when that server is silent. */
  @Column('jsonb', { nullable: true })
  profile: RemoteProfile | null;

  /** Another one each time `standing.muted` changes (`GroupPushTarget`). */
  @Column('uuid', { name: 'preference_id', default: () => 'uuidv7()' })
  preferenceId: string;

  /** When that server read `standing`, by its clock: what it said before is older. */
  @Column('timestamptz', { name: 'said_at' })
  saidAt: Date;

  /** When that server was last asked for the person's chats. */
  @Column('timestamptz', { name: 'asked_at' })
  askedAt: Date;
}

/**
 * An encrypted file of a group chat of another server, for a while: an
 * upload of someone here until that server has fetched it, then a copy as
 * of any file people here opened, so it is fetched once. No foreign keys:
 * a row goes with its file (GroupFilesElsewhere.sweep).
 */
@Entity('remote_group_files')
@Unique('remote_group_files_storage_key_key', ['storageKey'])
@Index('remote_group_files_used_at_idx', ['usedAt'])
export class RemoteGroupFile {
  /** The chat's owner: two servers may give two files one id. */
  @PrimaryColumn('uuid', {
    name: 'owner_id',
    primaryKeyConstraintName: 'remote_group_files_pkey',
  })
  ownerId: string;

  /** Its id on the chat's server; of an upload it hasn't taken yet, one of this server's. */
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'remote_group_files_pkey',
  })
  id: string;

  /** Who uploaded it, until the chat's server has it: it is handed to nobody else. */
  @Column('uuid', { name: 'uploader_id', nullable: true })
  uploaderId: string | null;

  @Column('text', { name: 'storage_key' })
  storageKey: string;

  @Column('integer', { name: 'byte_size' })
  byteSize: number;

  @Column('timestamptz', { name: 'used_at' })
  usedAt: Date;
}
