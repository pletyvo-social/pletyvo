import {
  Check,
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../users/user.entity.js';
import {
  NOTIFICATION_TYPES_SQL,
  type NotificationType,
} from './notification-types.js';

/**
 * A person's notification settings and read marker. No row: every type on,
 * nothing read with "mark all as read".
 */
@Entity('notification_settings')
// Only known types: a type added later is on until the person turns it off.
@Check(
  'notification_settings_muted_types_check',
  `"muted_types" <@ ARRAY[${NOTIFICATION_TYPES_SQL}]::text[]`,
)
export class NotificationSettings {
  @PrimaryColumn('uuid', {
    name: 'user_id',
    primaryKeyConstraintName: 'notification_settings_pkey',
  })
  userId: string;

  @OneToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'notification_settings_user_id_fkey',
  })
  user?: User;

  /** Types the person turned off: none of these is written for them. */
  @Column('text', { name: 'muted_types', array: true, default: () => "'{}'" })
  mutedTypes: NotificationType[];

  /**
   * Every notification up to this id is read (as Mastodon's markers):
   * unread is `id > read_upto AND read_at IS NULL`.
   */
  @Column('uuid', { name: 'read_upto', nullable: true })
  readUpto: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
