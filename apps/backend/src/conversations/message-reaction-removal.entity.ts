import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { Message } from './message.entity.js';

/**
 * Until when another server said a person's reactions to a message were
 * taken back (an `Undo`'s `published`): a reaction of theirs given no later
 * than that, handled late because it was tried again, stays out. Goes
 * with its message.
 */
@Entity('message_reaction_removals')
// For the foreign key: deleting an actor looks for their removals.
@Index('message_reaction_removals_actor_id_idx', ['actorId'])
export class MessageReactionRemoval {
  @PrimaryColumn('uuid', {
    name: 'message_id',
    primaryKeyConstraintName: 'message_reaction_removals_pkey',
  })
  messageId: string;

  @ManyToOne(() => Message, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'message_id',
    foreignKeyConstraintName: 'message_reaction_removals_message_id_fkey',
  })
  message?: Message;

  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'message_reaction_removals_pkey',
  })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'message_reaction_removals_actor_id_fkey',
  })
  actor?: Actor;

  @Column('timestamptz', { name: 'removed_before' })
  removedBefore: Date;
}
