import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { Message } from './message.entity.js';

/**
 * A person's reaction to a message: one emoji, encrypted on their device
 * under a chat key, so the server knows that they reacted and when, never
 * with what. One per person and message; a new one replaces it. A deleted
 * or expired message takes its reactions with it.
 */
@Entity('message_reactions')
@Check(
  'message_reactions_ciphertext_size_check',
  `octet_length("ciphertext") = 284`,
)
@Unique('message_reactions_uri_key', ['uri'])
// For the foreign key: deleting an actor looks for what they reacted.
@Index('message_reactions_actor_id_idx', ['actorId'])
export class MessageReaction {
  @PrimaryColumn('uuid', {
    name: 'message_id',
    primaryKeyConstraintName: 'message_reactions_pkey',
  })
  messageId: string;

  @ManyToOne(() => Message, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'message_id',
    foreignKeyConstraintName: 'message_reactions_message_id_fkey',
  })
  message?: Message;

  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'message_reactions_pkey',
  })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'message_reactions_actor_id_fkey',
  })
  actor?: Actor;

  /** New (UUIDv7) with every change: the newer reaction has the greater one. */
  @Column('uuid')
  id: string;

  /** The chat key it is encrypted with: the one in use when it was given. */
  @Column('uuid', { name: 'key_id' })
  keyId: string;

  @Column('bytea')
  ciphertext: Buffer;

  /** Its id between servers: `InstanceUrls.messageReaction()`, or the other server's. */
  @Column('text')
  uri: string;

  /**
   * Given while the other person had blocked who reacted: only they ever
   * see it, as with a message.
   */
  @Column('boolean', { default: false })
  undelivered: boolean;

  /** When it was given, by its server's clock: a later one replaces it, an older one doesn't. */
  @Column('timestamptz', { name: 'published_at' })
  publishedAt: Date;
}
