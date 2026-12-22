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
  UpdateDateColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';

/**
 * - `pending`: asked, not yet accepted (an actor that approves its followers
 *   by hand, or a follow sent to another server that hasn't answered).
 * - `accepted`: following. Groups accept every follow at once; people answer
 *   friend requests.
 */
export const FOLLOW_STATUSES = ['pending', 'accepted'] as const;
export type FollowStatus = (typeof FOLLOW_STATUSES)[number];

/**
 * One actor following another, local or remote on either side: remote
 * people following local ones now, and later local people following each
 * other and remote actors.
 */
@Entity('follows')
@Unique('follows_follower_actor_id_followed_actor_id_key', [
  'followerActorId',
  'followedActorId',
])
@Check('follows_status_check', `"status" IN ('pending', 'accepted')`)
@Check(
  'follows_message_check',
  `"message" IS NULL OR char_length("message") BETWEEN 1 AND 300`,
)
@Check('follows_not_self_check', `"follower_actor_id" <> "followed_actor_id"`)
// An actor's followers by status: deliveries and counts.
@Index('follows_followed_actor_id_status_idx', ['followedActorId', 'status'])
export class Follow {
  /** UUIDv7: the order of follower lists, and their cursor. */
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'follows_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('uuid', { name: 'follower_actor_id' })
  followerActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'follower_actor_id',
    foreignKeyConstraintName: 'follows_follower_actor_id_fkey',
  })
  follower?: Actor;

  @Column('uuid', { name: 'followed_actor_id' })
  followedActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'followed_actor_id',
    foreignKeyConstraintName: 'follows_followed_actor_id_fkey',
  })
  followed?: Actor;

  @Column('text', { default: 'pending' })
  status: FollowStatus;

  /** The Follow activity's id, when it came from (or went to) another server. */
  @Column('text', { nullable: true })
  uri: string | null;

  /** A few words sent with a friend request; only while it waits for an answer. */
  @Column('text', { nullable: true })
  message: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
