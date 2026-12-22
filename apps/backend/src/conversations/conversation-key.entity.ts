import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import type { EnvelopeInput } from '../e2ee/e2ee.schemas.js';
import { Conversation } from './conversation.entity.js';

/**
 * A chat key of a conversation, as its creator's device sealed it: wrapped
 * to both people and signed. The server keeps the envelope as it came and
 * can open none. A conversation has a new one after either person starts
 * over with new keys.
 */
@Entity('conversation_keys')
@Check(
  'conversation_keys_creator_key_version_check',
  `"creator_key_version" >= 1`,
)
@Check(
  'conversation_keys_envelope_check',
  `jsonb_typeof("envelope") = 'object'`,
)
@Index('conversation_keys_conversation_id_idx', ['conversationId'])
// For the foreign key: deleting an actor looks for the keys they made.
@Index('conversation_keys_creator_actor_id_idx', ['creatorActorId'])
export class ConversationKey {
  /** The key id its creator's device chose: what messages name. */
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'conversation_keys_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('uuid', { name: 'conversation_id' })
  conversationId: string;

  @ManyToOne(() => Conversation, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'conversation_id',
    foreignKeyConstraintName: 'conversation_keys_conversation_id_fkey',
  })
  conversation?: Conversation;

  @Column('uuid', { name: 'creator_actor_id' })
  creatorActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'creator_actor_id',
    foreignKeyConstraintName: 'conversation_keys_creator_actor_id_fkey',
  })
  creator?: Actor;

  /** The version of the creator's keys it is signed with. */
  @Column('integer', { name: 'creator_key_version' })
  creatorKeyVersion: number;

  @Column('jsonb')
  envelope: EnvelopeInput;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
