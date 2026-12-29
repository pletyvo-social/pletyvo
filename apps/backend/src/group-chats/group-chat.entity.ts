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
import { Actor } from '../actors/actor.entity.js';
import type {
  GroupDepartureInput,
  GroupInviteInput,
  GroupKeyEnvelopeInput,
} from './group-chat.schemas.js';

/**
 * A group chat: one chat key for all its members, as in a 1:1 chat for
 * two. Its name and picture are in `GroupChatProfile`, encrypted.
 */
@Entity('group_chats')
@Unique('group_chats_group_id_key', ['groupId'])
@Index('group_chats_owner_id_idx', ['ownerId'])
export class GroupChat {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'group_chats_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  /** The id its owner's device chose: what everything signed names. */
  @Column('uuid', { name: 'group_id' })
  groupId: string;

  @Column('uuid', { name: 'owner_id' })
  ownerId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'owner_id',
    foreignKeyConstraintName: 'group_chats_owner_id_fkey',
  })
  owner?: Actor;

  /**
   * The number of the list of members: one more whenever someone joins or
   * goes, or a member's keys change. A key is for one number, and only one
   * for the current number takes messages.
   */
  @Column('integer', { default: 1 })
  roster: number;

  /** The number of the owner's latest name and picture. */
  @Column('integer', { name: 'profile_number', default: 1 })
  profileNumber: number;

  /** The version of the owner's keys the latest one is signed with. */
  @Column('integer', { name: 'profile_key_version' })
  profileKeyVersion: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

export type GroupMemberState = 'invited' | 'member';

/** Someone in a group chat, or invited to it. Who goes has no row. */
@Entity('group_chat_members')
@Check('group_chat_members_state_check', `"state" IN ('invited', 'member')`)
@Check('group_chat_members_key_version_check', `"key_version" >= 1`)
@Index('group_chat_members_actor_id_idx', ['actorId'])
export class GroupChatMember {
  @PrimaryColumn('uuid', {
    name: 'chat_id',
    primaryKeyConstraintName: 'group_chat_members_pkey',
  })
  chatId: string;

  @ManyToOne(() => GroupChat, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'chat_id',
    foreignKeyConstraintName: 'group_chat_members_chat_id_fkey',
  })
  chat?: GroupChat;

  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'group_chat_members_pkey',
  })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'group_chat_members_actor_id_fkey',
  })
  actor?: Actor;

  @Column('text')
  state: GroupMemberState;

  /** The version of their keys they are in with (`GroupRoster.settle`). */
  @Column('integer', { name: 'key_version' })
  keyVersion: number;

  /** The owner's signed word that they may join; null for the owner. */
  @Column('jsonb', { nullable: true })
  invite: GroupInviteInput | null;

  /** The name and picture sealed to them, until they have a chat key. */
  @Column('bytea', { name: 'invite_profile', nullable: true })
  inviteProfile: Buffer | null;

  /** When they were invited, or made the chat. */
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  /** They see what comes after this message; null: everything. */
  @Column('uuid', { name: 'joined_after', nullable: true })
  joinedAfter: string | null;

  @Column('uuid', { name: 'last_read_message_id', nullable: true })
  lastReadMessageId: string | null;

  @Column('boolean', { default: false })
  muted: boolean;

  /** Another one each time `muted` changes (`GroupPushTarget`). */
  @Column('uuid', { name: 'preference_id', default: () => 'uuidv7()' })
  preferenceId: string;
}

/** A chat key's envelope, as its creator's device signed it. */
@Entity('group_chat_keys')
@Index('group_chat_keys_chat_id_roster_idx', ['chatId', 'roster'])
@Index('group_chat_keys_creator_id_idx', ['creatorId'])
export class GroupChatKey {
  /** The key id its creator's device chose: what messages name. */
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'group_chat_keys_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('uuid', { name: 'chat_id' })
  chatId: string;

  @ManyToOne(() => GroupChat, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'chat_id',
    foreignKeyConstraintName: 'group_chat_keys_chat_id_fkey',
  })
  chat?: GroupChat;

  @Column('uuid', { name: 'creator_id' })
  creatorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'creator_id',
    foreignKeyConstraintName: 'group_chat_keys_creator_id_fkey',
  })
  creator?: Actor;

  /** The number of the list of members it was made for. */
  @Column('integer')
  roster: number;

  @Column('jsonb')
  envelope: GroupKeyEnvelopeInput;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

/** A chat key sealed for one member: the encapsulation, then the key. */
@Entity('group_chat_key_wraps')
@Check('group_chat_key_wraps_wrap_check', `octet_length("wrap") = 1180`)
@Index('group_chat_key_wraps_actor_id_idx', ['actorId'])
export class GroupChatKeyWrap {
  @PrimaryColumn('uuid', {
    name: 'key_id',
    primaryKeyConstraintName: 'group_chat_key_wraps_pkey',
  })
  keyId: string;

  @ManyToOne(() => GroupChatKey, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'key_id',
    foreignKeyConstraintName: 'group_chat_key_wraps_key_id_fkey',
  })
  key?: GroupChatKey;

  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'group_chat_key_wraps_pkey',
  })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'group_chat_key_wraps_actor_id_fkey',
  })
  actor?: Actor;

  /** The version of the member's keys it is sealed to. */
  @Column('integer', { name: 'key_version' })
  keyVersion: number;

  @Column('bytea')
  wrap: Buffer;
}

/** The name and picture as the owner signed them, under one chat key. */
@Entity('group_chat_profiles')
@Check(
  'group_chat_profiles_ciphertext_check',
  `octet_length("ciphertext") <= 81948`,
)
export class GroupChatProfile {
  @PrimaryColumn('uuid', {
    name: 'key_id',
    primaryKeyConstraintName: 'group_chat_profiles_pkey',
  })
  keyId: string;

  @ManyToOne(() => GroupChatKey, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'key_id',
    foreignKeyConstraintName: 'group_chat_profiles_key_id_fkey',
  })
  key?: GroupChatKey;

  /** Which of the owner's names it is (`GroupChat.profileNumber`). */
  @Column('integer')
  number: number;

  @Column('bytea')
  ciphertext: Buffer;
}

/** A message, or a line about the group itself. */
export const GROUP_LINE_KINDS = [
  'created',
  'joined',
  'left',
  'removed',
  'renamed',
  'new_keys',
] as const;
export type GroupLineKind = (typeof GROUP_LINE_KINDS)[number];

/**
 * A message of a group chat, ciphertext its members' devices open; or a
 * line saying what happened to the group (`kind`), in the same order, seen
 * from the same moment on and gone at the same time. The id (UUIDv7) is
 * the order and the paging.
 */
@Entity('group_chat_messages')
@Check(
  'group_chat_messages_kind_check',
  `"kind" IN ('message', 'created', 'joined', 'left', 'removed', 'renamed', 'new_keys')`,
)
@Check(
  'group_chat_messages_message_check',
  `("kind" = 'message') = ("client_id" IS NOT NULL AND "key_id" IS NOT NULL)`,
)
@Check(
  'group_chat_messages_ciphertext_check',
  `("kind" = 'message' AND "deleted_at" IS NULL) = ("ciphertext" IS NOT NULL)`,
)
@Check(
  'group_chat_messages_ciphertext_size_check',
  `octet_length("ciphertext") <= 36141`,
)
// A send repeated after a timeout makes no second message.
@Unique('group_chat_messages_chat_sender_client_key', [
  'chatId',
  'senderId',
  'clientId',
])
@Index('group_chat_messages_chat_id_id_idx', ['chatId', 'id'])
@Index('group_chat_messages_key_id_idx', ['keyId'])
// For the foreign keys: deleting an actor looks for what they wrote.
@Index('group_chat_messages_sender_id_idx', ['senderId'])
@Index('group_chat_messages_subject_id_idx', ['subjectId'])
// What has expired, for the cleanup.
@Index('group_chat_messages_expires_at_idx', ['expiresAt'], {
  where: '"expires_at" IS NOT NULL',
})
export class GroupChatMessage {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'group_chat_messages_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('uuid', { name: 'chat_id' })
  chatId: string;

  @ManyToOne(() => GroupChat, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'chat_id',
    foreignKeyConstraintName: 'group_chat_messages_chat_id_fkey',
  })
  chat?: GroupChat;

  /** Who wrote it; of a line, who did it. */
  @Column('uuid', { name: 'sender_id' })
  senderId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'sender_id',
    foreignKeyConstraintName: 'group_chat_messages_sender_id_fkey',
  })
  sender?: Actor;

  @Column('text')
  kind: 'message' | GroupLineKind;

  /** The id the sending device gave it: part of what is signed. */
  @Column('uuid', { name: 'client_id', nullable: true })
  clientId: string | null;

  /** The chat key it is encrypted with. */
  @Column('uuid', { name: 'key_id', nullable: true })
  keyId: string | null;

  /** Null on a line, and once deleted. */
  @Column('bytea', { nullable: true })
  ciphertext: Buffer | null;

  /** Whom the owner removed. */
  @Column('uuid', { name: 'subject_id', nullable: true })
  subjectId: string | null;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'subject_id',
    foreignKeyConstraintName: 'group_chat_messages_subject_id_fkey',
  })
  subject?: Actor;

  /** The signed word of who left, or of the owner who removed someone. */
  @Column('jsonb', { nullable: true })
  proof: GroupDepartureInput | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column('timestamptz', { name: 'deleted_at', nullable: true })
  deletedAt: Date | null;

  /** When it is deleted for good (GroupMessagesCleanup). Null: kept. */
  @Column('timestamptz', { name: 'expires_at', nullable: true })
  expiresAt: Date | null;
}
