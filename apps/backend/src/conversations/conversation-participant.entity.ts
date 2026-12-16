import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { Conversation } from './conversation.entity.js';

/**
 * A conversation as one person of this server has it: what they see last
 * and read last, and, when the other person is on another server, how far
 * asking that server for missed messages has got. A person elsewhere has
 * no row here.
 */
@Entity('conversation_participants')
// (actor_id, last_message_id DESC): a person's lists, newest activity first.
@Index('conversation_participants_actor_id_last_message_id_idx', {
  synchronize: false,
})
export class ConversationParticipant {
  @PrimaryColumn('uuid', {
    name: 'conversation_id',
    primaryKeyConstraintName: 'conversation_participants_pkey',
  })
  conversationId: string;

  @ManyToOne(() => Conversation, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'conversation_id',
    foreignKeyConstraintName: 'conversation_participants_conversation_id_fkey',
  })
  conversation?: Conversation;

  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'conversation_participants_pkey',
  })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'conversation_participants_actor_id_fkey',
  })
  actor?: Actor;

  /**
   * The newest message this person sees: what their lists sort by. Null
   * until there is one, and the conversation is in no list of theirs.
   */
  @Column('uuid', { name: 'last_message_id', nullable: true })
  lastMessageId: string | null;

  @Column('uuid', { name: 'last_read_message_id', nullable: true })
  lastReadMessageId: string | null;

  /** The other server's cursor after the last page it answered. */
  @Column('text', { name: 'catch_up_cursor', nullable: true })
  catchUpCursor: string | null;

  @Column('timestamptz', { name: 'catch_up_asked_at', nullable: true })
  catchUpAskedAt: Date | null;

  /**
   * The next catch-up only moves the cursor to the end: what was sent
   * during a block or a declined request is never delivered.
   */
  @Column('boolean', { name: 'catch_up_discard', default: false })
  catchUpDiscard: boolean;
}
