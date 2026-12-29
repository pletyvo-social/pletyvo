import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull, Not } from 'typeorm';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { Clock } from '../common/clock.js';
import { newId } from '../common/ids.js';
import type { Viewer } from '../common/viewer.js';
import { attachmentUnavailable } from '../conversations/conversation.errors.js';
import { MAX_ATTACHMENT_BYTES } from '../e2ee/e2ee-sizes.js';
import { RemoteE2ee } from '../federation/remote-e2ee.js';
import { OpaqueFiles } from '../media/opaque-files.js';
import type {
  AttachmentLink,
  MessageAttachmentView,
} from '../messages/message.views.js';
import { groupUnavailable } from './group-chat.errors.js';
import { fileSizeWireSchema, fileWireSchema } from './group-chat-wire.js';
import {
  type Elsewhere,
  GroupChatsElsewhere,
} from './group-chats-elsewhere.service.js';
import { encryptedBytes } from './group-files.service.js';
import { RemoteGroupFile } from './remote-group-chat.entity.js';

/** How long a file nobody asks for is kept: its chat's server has it. */
const KEPT_MS = 24 * 60 * 60_000;
/** That server fetches the file before it answers: the largest, at 2 Mbit/s, and a little. */
const UPLOAD_TIMEOUT_MS = 120_000;
/** Files deleted at once. */
const BATCH = 100;

/**
 * The encrypted files of group chats of other servers: uploads on their
 * way there, and copies of what people here open, each fetched once.
 */
@Injectable()
export class GroupFilesElsewhere {
  private readonly logger = new Logger(GroupFilesElsewhere.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly chats: GroupChatsElsewhere,
    private readonly actors: ActorsService,
    private readonly remote: RemoteE2ee,
    private readonly files: OpaqueFiles,
    private readonly clock: Clock,
    private readonly activity: ActivityLog,
  ) {}

  /**
   * Keeps the file and tells the chat's server, which fetches it at once
   * (`/e2ee/files/{id}`, E2eeFederation) and answers the id it has there.
   */
  async upload(
    user: Viewer,
    chat: Elsewhere,
    file: { buffer: Buffer } | undefined,
  ): Promise<MessageAttachmentView> {
    const bytes = encryptedBytes(file);
    const size = bytes.length;
    const { ownerId } = chat;
    const id = newId();
    await this.keep({ ownerId, id, uploaderId: user.actorId }, bytes);
    try {
      const there = await this.chats.relay(
        user,
        chat,
        'POST',
        '/attachments',
        fileWireSchema,
        { body: { id, size }, timeoutMs: UPLOAD_TIMEOUT_MS },
      );
      if (there.size !== size) throw attachmentUnavailable();
      // A copy of that server's file now, and handed to nobody.
      await this.db
        .getRepository(RemoteGroupFile)
        .update({ ownerId, id }, { id: there.id, uploaderId: null });
      this.activity.record('attachment.uploaded', {
        userId: user.id ?? undefined,
        conversationId: chat.chatId,
        attachmentId: there.id,
      });
      return there;
    } catch (error) {
      await this.discard({ ownerId, id });
      throw error;
    }
  }

  /** Where the user's device downloads a file: that server says each time whether it may. */
  async link(
    user: Viewer,
    chat: Elsewhere,
    id: string,
  ): Promise<AttachmentLink> {
    const { size } = await this.chats.relay(
      user,
      chat,
      'GET',
      `/attachments/${id}`,
      fileSizeWireSchema,
    );
    const copy = { ownerId: chat.ownerId, id, uploaderId: IsNull() };
    const rows = this.db.getRepository(RemoteGroupFile);
    const kept = await rows.findOneBy(copy);
    const { affected } = await rows.update(copy, { usedAt: this.now() });
    if (kept && affected)
      return { url: this.files.link(kept.storageKey), size: kept.byteSize };
    const me = await this.actors.findById(user.actorId);
    if (!me) throw groupUnavailable();
    const bytes =
      size > MAX_ATTACHMENT_BYTES
        ? null
        : await this.remote.groupFile(me, chat.owner, chat.chatId, id, size);
    if (!bytes) throw attachmentUnavailable();
    await this.keep({ ownerId: chat.ownerId, id, uploaderId: null }, bytes);
    const { storageKey } = await rows.findOneByOrFail(copy);
    return { url: this.files.link(storageKey), size };
  }

  /** Deletes the files nobody asked for in a day. Never throws. */
  async sweep(): Promise<void> {
    const before = new Date(this.clock.now() - KEPT_MS);
    try {
      for (;;) {
        const swept = await this.db.transaction(async (tx) => {
          const rows = await tx.query<{ storage_key: string }[]>(
            `SELECT storage_key FROM remote_group_files WHERE used_at < $1
              ORDER BY used_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`,
            [before],
          );
          const keys = rows.map((row) => row.storage_key);
          if (keys.length === 0) return 0;
          await this.files.delete(keys);
          await tx.query(
            'DELETE FROM remote_group_files WHERE storage_key = ANY($1)',
            [keys],
          );
          return keys.length;
        });
        if (swept < BATCH) return;
      }
    } catch (error) {
      this.logger.error(
        'Deleting files of group chats of other servers failed; the next run tries again',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private now = () => new Date(this.clock.now());

  /** Stores the bytes under this key; what is there already stays. */
  private async keep(
    key: Pick<RemoteGroupFile, 'ownerId' | 'id' | 'uploaderId'>,
    bytes: Buffer,
  ): Promise<void> {
    const storageKey = await this.files.put(bytes);
    let kept = false;
    try {
      const { raw } = await this.db
        .createQueryBuilder()
        .insert()
        .into(RemoteGroupFile)
        .values({
          ...key,
          storageKey,
          byteSize: bytes.length,
          usedAt: this.now(),
        })
        .orIgnore()
        .returning('id')
        .execute();
      kept = (raw as unknown[]).length > 0;
    } finally {
      if (!kept) await this.delete([storageKey]);
    }
  }

  private async discard(
    key: Pick<RemoteGroupFile, 'ownerId' | 'id'>,
  ): Promise<void> {
    const rows = this.db.getRepository(RemoteGroupFile);
    const mine = { ...key, uploaderId: Not(IsNull()) };
    const row = await rows.findOneBy(mine);
    if (!row) return;
    await rows.delete(mine);
    await this.delete([row.storageKey]);
  }

  private async delete(storageKeys: string[]): Promise<void> {
    await this.files.delete(storageKeys).catch((error: unknown) => {
      this.logger.error(
        'Deleting a file that was not kept failed',
        error instanceof Error ? error.stack : String(error),
      );
    });
  }
}
