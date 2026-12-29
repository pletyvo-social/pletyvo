import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In } from 'typeorm';
import { ActivityLog } from '../common/activity-log.js';
import { Clock } from '../common/clock.js';
import { newId } from '../common/ids.js';
import type { Viewer } from '../common/viewer.js';
import {
  attachmentInvalid,
  attachmentNotFound,
  attachmentTooLarge,
  uploadInvalid,
  uploadRequired,
} from '../conversations/conversation.errors.js';
import { UNCLAIMED_ATTACHMENT_TTL_MS } from '../conversations/conversation-options.js';
import {
  FILE_MAGIC_HEX,
  MAX_ATTACHMENT_BYTES,
  MIN_ATTACHMENT_BYTES,
} from '../e2ee/e2ee-sizes.js';
import { OpaqueFiles } from '../media/opaque-files.js';
import type {
  AttachmentLink,
  MessageAttachmentView,
} from '../messages/message.views.js';
import { GroupChatAttachment } from './group-chat-attachment.entity.js';
import { GroupRoster } from './group-roster.service.js';

const FILE_MAGIC = Buffer.from(FILE_MAGIC_HEX, 'hex');
/** Files deleted at once. */
const BATCH = 100;

/** The bytes of an upload, if they are an encrypted file's: refused otherwise. */
export function encryptedBytes(file: { buffer: Buffer } | undefined): Buffer {
  if (!file) throw uploadRequired();
  const bytes = file.buffer;
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw attachmentTooLarge();
  if (
    bytes.length < MIN_ATTACHMENT_BYTES ||
    !bytes.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC)
  )
    throw uploadInvalid();
  return bytes;
}

/** The encrypted files of group chats. */
@Injectable()
export class GroupFiles {
  private readonly logger = new Logger(GroupFiles.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly roster: GroupRoster,
    private readonly files: OpaqueFiles,
    private readonly clock: Clock,
    private readonly activity: ActivityLog,
  ) {}

  /**
   * Keeps a file a member encrypted for this chat until a message of
   * theirs takes it, or a day passes. The server can check its size and
   * that it starts as an encrypted file does, nothing more.
   */
  async upload(
    user: Viewer,
    chatId: string,
    file: { buffer: Buffer } | undefined,
  ): Promise<MessageAttachmentView> {
    await this.roster.member(user.actorId, chatId);
    const bytes = encryptedBytes(file);
    const id = newId();
    const storageKey = await this.files.put(bytes);
    try {
      await this.db.getRepository(GroupChatAttachment).insert({
        id,
        chatId,
        uploaderId: user.actorId,
        storageKey,
        byteSize: bytes.length,
        // By the clock the sweep counts its day with.
        createdAt: new Date(this.clock.now()),
      });
    } catch (error) {
      await this.discard([storageKey]);
      throw error;
    }
    this.activity.record('attachment.uploaded', {
      userId: user.id ?? undefined,
      conversationId: chatId,
      attachmentId: id,
    });
    return attachmentView({ id, byteSize: bytes.length });
  }

  /**
   * Where the user's device downloads a file: their own upload, or one in
   * a message they see.
   */
  async link(
    user: Viewer,
    chatId: string,
    attachmentId: string,
  ): Promise<AttachmentLink> {
    const file = await this.find(user, chatId, attachmentId);
    return { url: this.files.link(file.storageKey), size: file.byteSize };
  }

  /** The file, when it is their own upload or in a message they see. */
  async find(
    user: Viewer,
    chatId: string,
    attachmentId: string,
  ): Promise<GroupChatAttachment> {
    const visible = await this.roster.visible(user.actorId, chatId);
    const file = await this.db.getRepository(GroupChatAttachment).findOneBy({
      id: attachmentId,
      chatId,
    });
    const theirs =
      file?.messageId === null
        ? file.uploaderId === user.actorId
        : file &&
          (await visible
            .andWhere('g.id = :id', { id: file.messageId })
            .getExists());
    if (!file || !theirs) throw attachmentNotFound();
    return file;
  }

  /** Puts the sender's own uploads for this chat into a message, each once. */
  async take(
    tx: EntityManager,
    ids: readonly string[],
    into: { chatId: string; senderId: string; messageId: string },
  ): Promise<void> {
    if (ids.length === 0) return;
    if (new Set(ids).size !== ids.length) throw attachmentInvalid();
    const taken = await tx
      .createQueryBuilder()
      .update(GroupChatAttachment)
      .set({ messageId: into.messageId })
      .where('id IN (:...ids) AND message_id IS NULL', { ids: [...ids] })
      .andWhere({ chatId: into.chatId, uploaderId: into.senderId })
      .execute();
    if (taken.affected !== ids.length) throw attachmentInvalid();
  }

  /** The files of each of these messages that has any, by message id. */
  async ofMessages(
    messageIds: readonly string[],
  ): Promise<Map<string, MessageAttachmentView[]>> {
    const files = new Map<string, MessageAttachmentView[]>();
    if (messageIds.length === 0) return files;
    const rows = await this.db.getRepository(GroupChatAttachment).find({
      where: { messageId: In([...messageIds]) },
      order: { id: 'ASC' },
    });
    for (const row of rows)
      files.set(row.messageId!, [
        ...(files.get(row.messageId!) ?? []),
        attachmentView(row),
      ]);
    return files;
  }

  /** The files of a message that is being deleted: nobody's any more. */
  async release(tx: EntityManager, messageId: string): Promise<void> {
    await tx.update(
      GroupChatAttachment,
      { messageId },
      { messageId: null, chatId: null },
    );
  }

  /**
   * Deletes the files nobody may have any more: of deleted messages and
   * chats, of people who are gone, and uploads no message took in a day.
   * First the row lets go of the chat, so no message takes the file, then
   * the file goes, then the row: what fails is tried again next time.
   * Never throws. Safe on several instances at once.
   */
  async sweep(): Promise<number> {
    const cutoff = new Date(this.clock.now() - UNCLAIMED_ATTACHMENT_TTL_MS);
    let deleted = 0;
    try {
      for (;;) {
        const [rows] = await this.db.query<
          [{ id: string; storage_key: string }[], number]
        >(
          `UPDATE group_chat_attachments SET chat_id = NULL WHERE id IN (
             SELECT id FROM group_chat_attachments
              WHERE message_id IS NULL
                AND (chat_id IS NULL OR uploader_id IS NULL OR created_at < $1)
              ORDER BY created_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
           RETURNING id, storage_key`,
          [cutoff],
        );
        if (rows.length === 0) break;
        await this.files.delete(rows.map((row) => row.storage_key));
        await this.db
          .getRepository(GroupChatAttachment)
          .delete({ id: In(rows.map((row) => row.id)) });
        deleted += rows.length;
        if (rows.length < BATCH) break;
      }
    } catch (error) {
      this.logger.error(
        'Deleting files of group chats failed; the next run tries again',
        error instanceof Error ? error.stack : String(error),
      );
    }
    return deleted;
  }

  private async discard(storageKeys: string[]): Promise<void> {
    await this.files.delete(storageKeys).catch((error: unknown) => {
      this.logger.error(
        'Deleting a file that was not kept failed',
        error instanceof Error ? error.stack : String(error),
      );
    });
  }
}

/** `ref`, what the message names it by, is the same id: the file is of this server. */
function attachmentView({
  id,
  byteSize,
}: Pick<GroupChatAttachment, 'id' | 'byteSize'>): MessageAttachmentView {
  return { id, ref: id, size: byteSize };
}
