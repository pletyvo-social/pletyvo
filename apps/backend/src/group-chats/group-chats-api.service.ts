import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import type { Viewer } from '../common/viewer.js';
import { uploadInvalid } from '../conversations/conversation.errors.js';
import { E2eeAccounts } from '../e2ee/e2ee-accounts.service.js';
import type { AccountRecordInput } from '../e2ee/e2ee.schemas.js';
import { RemoteE2ee } from '../federation/remote-e2ee.js';
import type { MarkReadInput } from '../messages/message.schemas.js';
import type { MessageAttachmentView } from '../messages/message.views.js';
import { SignerLimits } from '../rate-limit/signer-limits.js';
import { GroupChat, GroupChatMember } from './group-chat.entity.js';
import { groupUnavailable, recordNotTheirs } from './group-chat.errors.js';
import type { GroupStandingAnswer } from './group-chat-notice.js';
import type {
  GroupDepartureInput,
  GroupNotificationsInput,
  SentGroupFileInput,
} from './group-chat.schemas.js';
import { GroupChatsService } from './group-chats.service.js';
import { GroupFiles } from './group-files.service.js';
import { GroupMessagesService } from './group-messages.service.js';
import { GroupRoster } from './group-roster.service.js';
import { GroupStamps } from './group-stamps.js';

/** Someone of another server, as the services of group chats take them. */
export const viewerOf = (signer: Actor): Viewer => ({
  id: null,
  actorId: signer.id,
});

/**
 * What people of other servers do in group chats here differently from
 * people of this one: their server keeps their keys and their files, and
 * their copy of where they stand.
 */
@Injectable()
export class GroupChatsApiService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly chats: GroupChatsService,
    private readonly messages: GroupMessagesService,
    private readonly files: GroupFiles,
    private readonly roster: GroupRoster,
    private readonly accounts: E2eeAccounts,
    private readonly remote: RemoteE2ee,
    private readonly limits: SignerLimits,
    private readonly stamps: GroupStamps,
  ) {}

  /** They go, by their own word: nobody of another server owns a chat here. */
  depart(
    signer: Actor,
    chatId: string,
    proof: GroupDepartureInput | null,
  ): Promise<void> {
    return this.chats.depart(viewerOf(signer), chatId, {
      memberId: signer.id,
      proof,
    });
  }

  async notifications(
    signer: Actor,
    chatId: string,
    input: GroupNotificationsInput,
  ): Promise<GroupStandingAnswer> {
    await this.chats.notifications(viewerOf(signer), chatId, input);
    return this.standing(signer, chatId);
  }

  async read(
    signer: Actor,
    chatId: string,
    input: MarkReadInput,
  ): Promise<GroupStandingAnswer> {
    await this.messages.markRead(viewerOf(signer), chatId, input);
    return this.standing(signer, chatId);
  }

  /**
   * They started over with new keys: kept as their current record, which
   * takes them out of the chats they are in here, as anyone.
   */
  async replaceRecord(
    signer: Actor,
    record: AccountRecordInput,
  ): Promise<void> {
    if (record.actor !== signer.uri) throw recordNotTheirs();
    if (
      !(await this.db.manager.existsBy(GroupChatMember, {
        actorId: signer.id,
      }))
    )
      throw groupUnavailable();
    await this.accounts.storeRemote(signer, record);
    // Failed, it is not answered as done: their server says it again.
    await this.roster.settleAll(signer.id);
  }

  /** Reads a file they encrypted for the chat from their server, and keeps it. */
  async upload(
    signer: Actor,
    chatId: string,
    { id, size }: SentGroupFileInput,
  ): Promise<MessageAttachmentView> {
    const viewer = viewerOf(signer);
    await this.roster.member(signer.id, chatId);
    await this.limits.files(signer);
    const chat = await this.db.getRepository(GroupChat).findOne({
      where: { id: chatId },
      relations: { owner: true },
    });
    if (!chat?.owner) throw groupUnavailable();
    // Asked for in the name of the one person of this server who is
    // always in the chat.
    const buffer = await this.remote.file(chat.owner, signer, id, size);
    if (!buffer) throw uploadInvalid();
    return this.files.upload(viewer, chatId, { buffer });
  }

  /** `read`'s answer, and when it was asked for: what changes meanwhile is later. */
  async stamped<T extends object>(
    read: () => Promise<T>,
  ): Promise<T & { at: string }> {
    const at = this.stamps.next();
    return { at, ...(await read()) };
  }

  private async standing(
    { id }: Actor,
    chatId: string,
  ): Promise<GroupStandingAnswer> {
    return this.stamped(async () => {
      const now = (await this.chats.standings(chatId, [id])).get(id);
      if (!now) throw groupUnavailable();
      return { now };
    });
  }
}
