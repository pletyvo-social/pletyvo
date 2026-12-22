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
import { Conversation } from './conversation.entity.js';

/**
 * A message: ciphertext only its two people's devices open. The id
 * (UUIDv7) is the order and the paging. A deleted one keeps its row,
 * without the ciphertext, so a device that was away learns of it.
 */
@Entity('messages')
@Check(
  'messages_ciphertext_check',
  `("deleted_at" IS NULL) = ("ciphertext" IS NOT NULL)`,
)
@Check('messages_ciphertext_size_check', `octet_length("ciphertext") <= 32768`)
@Check(
  'messages_retention_minutes_check',
  `"retention_minutes" = 0 OR "retention_minutes" BETWEEN 10 AND 5256000`,
)
@Unique('messages_uri_key', ['uri'])
// A send repeated after a timeout makes no second message.
@Unique('messages_conversation_sender_client_key', [
  'conversationId',
  'senderActorId',
  'clientId',
])
@Index('messages_conversation_id_id_idx', ['conversationId', 'id'])
// For the foreign key: deleting an actor looks for what they sent.
@Index('messages_sender_actor_id_idx', ['senderActorId'])
// What has expired, for the cleanup (partial: WHERE expires_at IS NOT NULL).
@Index('messages_expires_at_idx', { synchronize: false })
export class Message {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'messages_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('uuid', { name: 'conversation_id' })
  conversationId: string;

  @ManyToOne(() => Conversation, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'conversation_id',
    foreignKeyConstraintName: 'messages_conversation_id_fkey',
  })
  conversation?: Conversation;

  @Column('uuid', { name: 'sender_actor_id' })
  senderActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'sender_actor_id',
    foreignKeyConstraintName: 'messages_sender_actor_id_fkey',
  })
  sender?: Actor;

  /** The id the sending device gave it: part of what its ciphertext is bound to. */
  @Column('uuid', { name: 'client_id' })
  clientId: string;

  /**
   * The chat key it is encrypted with. No foreign key: from another server
   * a message may arrive before its key.
   */
  @Column('uuid', { name: 'key_id' })
  keyId: string;

  /** Null once deleted. */
  @Column('bytea', { nullable: true })
  ciphertext: Buffer | null;

  /** Its permanent id between servers: `InstanceUrls.message()`, or the other server's. */
  @Column('text')
  uri: string;

  /**
   * Sent while the other person had blocked the sender or declined their
   * request: only its sender ever sees it.
   */
  @Column('boolean', { default: false })
  undelivered: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column('timestamptz', { name: 'deleted_at', nullable: true })
  deletedAt: Date | null;
  /**
   * When it is deleted for good, row and files (MessageRetentionCleanup):
   * its conversation's retention when it was stored. Null: kept.
   */
  @Column('timestamptz', { name: 'expires_at', nullable: true })
  expiresAt: Date | null;

  /**
   * On a message that changed the conversation's retention, the value it
   * set, in minutes (0: deleting turned off); null on any other. Its
   * ciphertext says the same to the two people; this is what servers read.
   */
  @Column('integer', { name: 'retention_minutes', nullable: true })
  retentionMinutes: number | null;
}
