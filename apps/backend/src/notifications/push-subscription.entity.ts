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
import { User } from '../users/user.entity.js';

/**
 * A browser's or the phone app's Web Push subscription, one per sign-in: it
 * goes when that sign-in ends (signed out, ended elsewhere, expired), so a
 * device someone signed out of shows none of their notifications.
 */
@Entity('push_subscriptions')
@Unique('push_subscriptions_endpoint_key', ['endpoint'])
@Unique('push_subscriptions_session_family_id_key', ['sessionFamilyId'])
@Check('push_subscriptions_failure_count_check', `"failure_count" >= 0`)
@Index('push_subscriptions_user_id_idx', ['userId'])
export class PushSubscription {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'push_subscriptions_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('uuid', { name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'push_subscriptions_user_id_fkey',
  })
  user?: User;

  /** The sign-in (`refresh_tokens.family_id`) it belongs to. */
  @Column('text', { name: 'session_family_id' })
  sessionFamilyId: string;

  /** The browser's address at its push service; an iPhone's at the push relay. */
  @Column('text')
  endpoint: string;

  /** The device's keys for encrypting what's sent (base64url). */
  @Column('text')
  p256dh: string;

  @Column('text')
  auth: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column('timestamptz', { name: 'last_success_at', nullable: true })
  lastSuccessAt: Date | null;

  /** Failed sends in a row; too many, and it's dropped. */
  @Column('integer', { name: 'failure_count', default: 0 })
  failureCount: number;
}
