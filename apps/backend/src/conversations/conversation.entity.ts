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

/**
 * A conversation of two people, one row for the pair. When both are on
 * this server they share it; with a person elsewhere it is this server's
 * copy, and their server keeps its own.
 *
 * Accepted, or a request: opened by someone who is not a friend, it waits
 * for the other person to answer, accept or decline
 * (`conversation-rules.ts`).
 */
@Entity('conversations')
@Check('conversations_actor_order_check', `"actor_low_id" < "actor_high_id"`)
@Check(
  'conversations_opened_by_check',
  `"opened_by_actor_id" IN ("actor_low_id", "actor_high_id")`,
)
@Check(
  'conversations_answer_check',
  `"accepted_at" IS NULL OR "declined_at" IS NULL`,
)
@Check(
  'conversations_message_retention_minutes_check',
  `"message_retention_minutes" BETWEEN 10 AND 5256000`,
)
@Unique('conversations_actor_pair_key', ['actorLowId', 'actorHighId'])
// For the foreign keys: deleting an actor looks for their conversations.
@Index('conversations_actor_high_id_idx', ['actorHighId'])
@Index('conversations_opened_by_actor_id_idx', ['openedByActorId'])
export class Conversation {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'conversations_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  /** The two people, the lesser id first, so a pair has one row. */
  @Column('uuid', { name: 'actor_low_id' })
  actorLowId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_low_id',
    foreignKeyConstraintName: 'conversations_actor_low_id_fkey',
  })
  actorLow?: Actor;

  @Column('uuid', { name: 'actor_high_id' })
  actorHighId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_high_id',
    foreignKeyConstraintName: 'conversations_actor_high_id_fkey',
  })
  actorHigh?: Actor;

  /** Who wrote first: a request is theirs. */
  @Column('uuid', { name: 'opened_by_actor_id' })
  openedByActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'opened_by_actor_id',
    foreignKeyConstraintName: 'conversations_opened_by_actor_id_fkey',
  })
  openedBy?: Actor;

  /** Set from the start between friends; for good once set. */
  @Column('timestamptz', { name: 'accepted_at', nullable: true })
  acceptedAt: Date | null;

  /** The other person turned the request down. Who asked is not told. */
  @Column('timestamptz', { name: 'declined_at', nullable: true })
  declinedAt: Date | null;

  /**
   * How long its messages are kept, in minutes: each new message expires
   * that long after it is stored. Null: kept (also every conversation
   * from before there was a retention). A new one takes
   * DEFAULT_MESSAGE_RETENTION; a message of either person changes it.
   */
  @Column('integer', { name: 'message_retention_minutes', nullable: true })
  messageRetentionMinutes: number | null;

  /**
   * When the retention was chosen in the chat, here or on the other
   * person's server (null: never, it is this server's default). A choice
   * told again, or late, is taken only if it is newer.
   */
  @Column('timestamptz', {
    name: 'message_retention_chosen_at',
    nullable: true,
  })
  messageRetentionChosenAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
