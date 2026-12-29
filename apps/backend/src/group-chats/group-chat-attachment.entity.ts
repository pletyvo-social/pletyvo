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
import { GroupChat, GroupChatMessage } from './group-chat.entity.js';

/**
 * A file of a group chat, encrypted on its sender's device: waiting for a
 * message to take it, or in one. The server knows its size and nothing
 * else. The row outlives its message, chat and uploader, emptied, until
 * the stored file is deleted (`GroupFiles.sweep`): a file is never left
 * behind with nothing that knows of it.
 */
@Entity('group_chat_attachments')
@Check(
  'group_chat_attachments_byte_size_check',
  `"byte_size" BETWEEN 0 AND 26220812`,
)
@Unique('group_chat_attachments_storage_key_key', ['storageKey'])
// For the foreign keys, and the files of a page of messages.
@Index('group_chat_attachments_chat_id_idx', ['chatId'])
@Index('group_chat_attachments_uploader_id_idx', ['uploaderId'])
@Index('group_chat_attachments_message_id_idx', ['messageId'])
// What the sweep looks through.
@Index('group_chat_attachments_loose_idx', ['createdAt'], {
  where: '"message_id" IS NULL',
})
export class GroupChatAttachment {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'group_chat_attachments_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  /** Null: nobody may have the file any more, and the sweep deletes it. */
  @Column('uuid', { name: 'chat_id', nullable: true })
  chatId: string | null;

  @ManyToOne(() => GroupChat, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'chat_id',
    foreignKeyConstraintName: 'group_chat_attachments_chat_id_fkey',
  })
  chat?: GroupChat | null;

  @Column('uuid', { name: 'uploader_id', nullable: true })
  uploaderId: string | null;

  @ManyToOne(() => Actor, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'uploader_id',
    foreignKeyConstraintName: 'group_chat_attachments_uploader_id_fkey',
  })
  uploader?: Actor | null;

  /** The message that uses it; null until one does. */
  @Column('uuid', { name: 'message_id', nullable: true })
  messageId: string | null;

  @ManyToOne(() => GroupChatMessage, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'message_id',
    foreignKeyConstraintName: 'group_chat_attachments_message_id_fkey',
  })
  message?: GroupChatMessage | null;

  @Column('text', { name: 'storage_key' })
  storageKey: string;

  /** The encrypted size, in bytes. */
  @Column('integer', { name: 'byte_size' })
  byteSize: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
