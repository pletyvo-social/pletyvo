import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { GroupChatMessage } from './group-chat.entity.js';

/**
 * A person's reaction to a message of a group chat: one emoji, signed and
 * encrypted on their device, so the server knows that they reacted and
 * when, never with what. One per person and message; a new one replaces
 * it. A deleted or expired message takes its reactions with it.
 */
@Entity('group_chat_reactions')
@Check(
  'group_chat_reactions_ciphertext_check',
  `octet_length("ciphertext") = 3657`,
)
// For the foreign key: deleting an actor looks for what they reacted.
@Index('group_chat_reactions_actor_id_idx', ['actorId'])
// For the cleanup: a chat key goes once nothing is encrypted with it.
@Index('group_chat_reactions_key_id_idx', ['keyId'])
export class GroupChatReaction {
  @PrimaryColumn('uuid', {
    name: 'message_id',
    primaryKeyConstraintName: 'group_chat_reactions_pkey',
  })
  messageId: string;

  @ManyToOne(() => GroupChatMessage, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'message_id',
    foreignKeyConstraintName: 'group_chat_reactions_message_id_fkey',
  })
  message?: GroupChatMessage;

  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'group_chat_reactions_pkey',
  })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'group_chat_reactions_actor_id_fkey',
  })
  actor?: Actor;

  /** The chat key it is encrypted with: the one in use when it was given. */
  @Column('uuid', { name: 'key_id' })
  keyId: string;

  @Column('bytea')
  ciphertext: Buffer;

  /** When it was given or last changed. */
  @Column('timestamptz', { name: 'reacted_at' })
  reactedAt: Date;
}
