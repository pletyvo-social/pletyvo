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
import { MUTE_TYPES_SQL, type MuteType } from './notification-types.js';

/**
 * A person's notification settings and read marker. No row: every type on,
 * nothing read with "mark all as read".
 */
@Entity('notification_settings')
// Only known types: a type added later is on until the person turns it off.
@Check(
  'notification_settings_muted_types_check',
  `"muted_types" <@ ARRAY[${MUTE_TYPES_SQL}]::text[]`,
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

  /**
   * Types the person turned off: no notification of these is written for
   * them, and with `message`, no new message is pushed to them.
   */
  @Column('text', { name: 'muted_types', array: true, default: () => "'{}'" })
  mutedTypes: MuteType[];

  /**
   * Every notification up to this id is read (as Mastodon's markers):
   * unread is `id > read_upto AND read_at IS NULL`.
   */
  @Column('uuid', { name: 'read_upto', nullable: true })
  readUpto: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
