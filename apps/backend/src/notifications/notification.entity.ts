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
import { Post } from '../posts/post.entity.js';
import { User } from '../users/user.entity.js';
import {
  NOTIFICATION_TYPES_SQL,
  type NotificationType,
} from './notification-types.js';

/**
 * One thing that happened, told to one person of this server. It points at
 * `users`, not `actors`, so a row for someone on another server can't be
 * written even by mistake: their own server tells them.
 */
@Entity('notifications')
@Check('notifications_type_check', `"type" IN (${NOTIFICATION_TYPES_SQL})`)
// The same thing told twice (a delivery repeated by another server) is one row.
@Unique('notifications_recipient_user_id_source_key_key', [
  'recipientUserId',
  'sourceKey',
])
// A person's list, the latest first (scanned backwards), and their groups.
@Index('notifications_recipient_user_id_id_idx', ['recipientUserId', 'id'])
@Index('notifications_recipient_user_id_group_key_id_idx', [
  'recipientUserId',
  'groupKey',
  'id',
])
// What `unnotify()` deletes: by source, and by post when it's deleted.
@Index('notifications_source_key_idx', ['sourceKey'])
@Index('notifications_post_id_idx', ['postId'])
export class Notification {
  /** UUIDv7: the order of the list, its cursor, and the "read up to" marker. */
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'notifications_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('uuid', { name: 'recipient_user_id' })
  recipientUserId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'recipient_user_id',
    foreignKeyConstraintName: 'notifications_recipient_user_id_fkey',
  })
  recipient?: User;

  @Column('text')
  type: NotificationType;

  /** Who did it, from this server or another. */
  @Column('uuid', { name: 'actor_id' })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'notifications_actor_id_fkey',
  })
  actor?: Actor;

  @Column('uuid', { name: 'post_id', nullable: true })
  postId: string | null;

  @ManyToOne(() => Post, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'post_id',
    foreignKeyConstraintName: 'notifications_post_id_fkey',
  })
  post?: Post;

  /** The comment it's about. Gets its foreign key once comments are in. */
  @Column('uuid', { name: 'comment_id', nullable: true })
  commentId: string | null;

  /** The group, for the group types. */
  @Column('uuid', { name: 'group_id', nullable: true })
  groupId: string | null;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'group_id',
    foreignKeyConstraintName: 'notifications_group_id_fkey',
  })
  group?: Actor;

  /** `groupKeyOf()`: rows with the same key show as one. */
  @Column('text', { name: 'group_key' })
  groupKey: string;

  /** What happened, such as `like:{actorId}:{postId}`: one row each, and what `unnotify()` finds. */
  @Column('text', { name: 'source_key' })
  sourceKey: string;

  /** The activity's id, when it came from another server (for its Undo or Delete). */
  @Column('text', { name: 'activity_uri', nullable: true })
  activityUri: string | null;

  /** `post_failed`: what the post said, for its author to use again. */
  @Column('text', { name: 'failed_post_text', nullable: true })
  failedPostText: string | null;

  /** `post_failed`: the error code of why. */
  @Column('text', { nullable: true })
  failure: string | null;

  /** Read by opening it. "Mark all as read" moves `NotificationSettings.readUpto` instead. */
  @Column('timestamptz', { name: 'read_at', nullable: true })
  readAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
