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
import { Message } from './message.entity.js';

/**
 * A file of a message, encrypted on the sender's device: uploaded here for
 * one conversation and waiting for a message to name it, attached to one,
 * or announced by a message from another server and fetched from there
 * when someone asks for it. The server knows its size and nothing else.
 */
@Entity('message_attachments')
@Check(
  'message_attachments_byte_size_check',
  `"byte_size" BETWEEN 0 AND 26220812`,
)
@Unique('message_attachments_storage_key_key', ['storageKey'])
// A file another server announced, by its id there: once per conversation.
@Unique('message_attachments_conversation_remote_key', [
  'conversationId',
  'remoteId',
])
@Index('message_attachments_message_id_idx', ['messageId'])
// For the foreign key: deleting an actor looks for what they uploaded.
@Index('message_attachments_uploader_actor_id_idx', ['uploaderActorId'])
// Uploads no message named yet, by age, for the cleanup (partial: WHERE message_id IS NULL).
@Index('message_attachments_unclaimed_idx', { synchronize: false })
export class MessageAttachment {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'message_attachments_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('uuid', { name: 'conversation_id' })
  conversationId: string;

  @ManyToOne(() => Conversation, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'conversation_id',
    foreignKeyConstraintName: 'message_attachments_conversation_id_fkey',
  })
  conversation?: Conversation;

  /** Who uploaded it, or sent the message that announced it. */
  @Column('uuid', { name: 'uploader_actor_id' })
  uploaderActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'uploader_actor_id',
    foreignKeyConstraintName: 'message_attachments_uploader_actor_id_fkey',
  })
  uploader?: Actor;

  /** The message that uses it; null until one does. */
  @Column('uuid', { name: 'message_id', nullable: true })
  messageId: string | null;

  @ManyToOne(() => Message, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'message_id',
    foreignKeyConstraintName: 'message_attachments_message_id_fkey',
  })
  message?: Message;

  /** Where the ciphertext is in the media storage; null while it is only on the other server. */
  @Column('text', { name: 'storage_key', nullable: true })
  storageKey: string | null;

  /** The encrypted size, in bytes. */
  @Column('integer', { name: 'byte_size' })
  byteSize: number;

  /** Its id on the sender's server, for a file from there. */
  @Column('uuid', { name: 'remote_id', nullable: true })
  remoteId: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
