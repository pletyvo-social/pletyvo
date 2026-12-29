import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import {
  AttachmentUpload,
  type UploadedBytes,
} from '../messages/attachment-upload.interceptor.js';
import {
  attachmentIdParamSchema,
  type MarkReadInput,
  markReadSchema,
  messageIdParamSchema,
  type MessagePageQuery,
  messagePageQuerySchema,
} from '../messages/message.schemas.js';
import {
  type AttachmentLink,
  attachmentLinkSchema,
  type MessageAttachmentView,
  messageAttachmentSchema,
} from '../messages/message.views.js';
import { ApiRoute } from '../openapi/api-route.js';
import {
  ATTACHMENT_UPLOAD_THROTTLE,
  MESSAGE_SEND_THROTTLE,
} from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import {
  chatIdParamSchema,
  type GroupKeyInput,
  groupKeySchema,
  type GroupKeysQuery,
  groupKeysQuerySchema,
  type GroupRecordsInput,
  groupRecordsSchema,
  type GroupTrustInput,
  groupTrustSchema,
  type PutGroupProfileInput,
  putGroupProfileSchema,
  type ReactInGroupInput,
  reactInGroupSchema,
  type SendGroupMessageInput,
  sendGroupMessageSchema,
} from './group-chat.schemas.js';
import {
  type GroupKeyList,
  groupKeyListSchema,
  type GroupMessagePage,
  groupMessagePageSchema,
  type GroupMessageView,
  groupMessageViewSchema,
  type GroupProfileView,
  groupProfileViewSchema,
  type GroupReactionList,
  groupReactionListSchema,
  type GroupRecordList,
  groupRecordListSchema,
} from './group-chat.views.js';
import { GroupChatKeys } from './group-chat-keys.service.js';
import {
  CHAT_SERVER_SILENT,
  GROUP_KEY_INVALID,
  GROUP_STALE,
  NOT_IN_GROUP,
} from './group-chats.controller.js';
import { GroupChatsElsewhere } from './group-chats-elsewhere.service.js';
import { GroupFilesElsewhere } from './group-files-elsewhere.service.js';
import { GroupFiles } from './group-files.service.js';
import { GroupMessagesService } from './group-messages.service.js';
import { GroupReactions } from './group-reactions.service.js';

const NO_MESSAGE = {
  ...NOT_IN_GROUP,
  MESSAGE_NOT_FOUND: 'No such message the user sees in it, or it was deleted.',
};

/**
 * What is encrypted in a group chat: its keys, its name, its messages and
 * what goes with them. Of a chat of another Pletyvo server it is asked of
 * that one (GroupChatsElsewhere).
 */
@Controller('group-chats/:id')
export class GroupMessagesController {
  constructor(
    private readonly chatKeys: GroupChatKeys,
    private readonly messages: GroupMessagesService,
    private readonly reactions: GroupReactions,
    private readonly files: GroupFiles,
    private readonly elsewhere: GroupChatsElsewhere,
    private readonly filesElsewhere: GroupFilesElsewhere,
  ) {}

  @ApiRoute({
    summary: 'Chat keys of a group chat',
    description:
      'Each as its creator signed it, with the user’s own wrap alone. The device opens it, checks who made it and that it names exactly the members it knows of.',
    response: {
      description: 'Those the user has a wrap of.',
      schema: groupKeyListSchema,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: NOT_IN_GROUP,
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Get('keys')
  async keys(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Query({ schema: groupKeysQuerySchema }) { ids }: GroupKeysQuery,
  ): Promise<GroupKeyList> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.keys(user, chat, ids)
      : this.chatKeys.list(user, id, ids);
  }

  @ApiRoute({
    summary: 'Add a chat key',
    description:
      'For exactly the members there are now, made by whoever writes first after a change of members. The same key again changes nothing.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Stored.' },
    errors: {
      [HttpStatus.NOT_FOUND]: NOT_IN_GROUP,
      [HttpStatus.CONFLICT]: GROUP_STALE,
      [HttpStatus.UNPROCESSABLE_ENTITY]: GROUP_KEY_INVALID,
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Throttle(MESSAGE_SEND_THROTTLE)
  @Post('keys')
  async addKey(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: groupKeySchema }) input: GroupKeyInput,
  ): Promise<void> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.addKey(user, chat, input)
      : this.chatKeys.add(user, id, input);
  }

  @ApiRoute({
    summary: 'The name and picture of a group chat',
    description:
      'The latest the user has a chat key for, with that key and the key records that check both.',
    response: { description: 'Encrypted.', schema: groupProfileViewSchema },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        GROUP_CHAT_UNAVAILABLE:
          'Not the user’s chat, or no key of theirs has a name yet (`GroupChat.profile` is null).',
      },
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Get('profile')
  async profile(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
  ): Promise<GroupProfileView> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.profile(user, chat)
      : this.chatKeys.profile(user, id);
  }

  @ApiRoute({
    summary: 'Rename a group chat, or carry its name over to a new key',
    description:
      'The next number is a new name, from the owner. The current number is the same one, as the owner signed it, under another key: any member adds it to a key that lacks it.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Stored.' },
    errors: {
      [HttpStatus.NOT_FOUND]: NOT_IN_GROUP,
      [HttpStatus.FORBIDDEN]: { FORBIDDEN: 'Only the owner renames.' },
      [HttpStatus.CONFLICT]: GROUP_STALE,
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Throttle(MESSAGE_SEND_THROTTLE)
  @Put('profile')
  async putProfile(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: putGroupProfileSchema }) input: PutGroupProfileInput,
  ): Promise<void> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.putProfile(user, chat, input)
      : this.chatKeys.putProfile(user, id, input);
  }

  @ApiRoute({
    summary: 'Key records of people of a group chat',
    description:
      'The versions that chat keys, messages and invitations name, with the user’s marks about each person. The device compares each record with its marks before it goes by it.',
    response: { description: 'The records.', schema: groupRecordListSchema },
    errors: {
      [HttpStatus.NOT_FOUND]: NOT_IN_GROUP,
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Post('records')
  async records(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: groupRecordsSchema }) input: GroupRecordsInput,
  ): Promise<GroupRecordList> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.recordsOf(user, chat, input)
      : this.chatKeys.records(user, id, input);
  }

  @ApiRoute({
    summary: 'Accept key versions of people of a group chat',
    description:
      'As `PUT /e2ee/trust/{handle}` does for one person: all of them or none.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Stored.' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...NOT_IN_GROUP,
        E2EE_NOT_AVAILABLE:
          'Someone is not of this chat, or has no such key version.',
      },
    },
  })
  @Can.Anyone()
  @Put('trust')
  async trust(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: groupTrustSchema }) input: GroupTrustInput,
  ): Promise<void> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.trust(user, input)
      : this.chatKeys.trust(user, id, input);
  }

  @ApiRoute({
    summary: 'Messages of a group chat',
    description:
      'What the user sees from when they joined, and lines about the group among them.',
    response: { description: 'A page.', schema: groupMessagePageSchema },
    errors: {
      [HttpStatus.NOT_FOUND]: NOT_IN_GROUP,
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Get('messages')
  async page(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Query({ schema: messagePageQuerySchema }) query: MessagePageQuery,
  ): Promise<GroupMessagePage> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.page(user, chat, query)
      : this.messages.page(user, id, query);
  }

  @ApiRoute({
    summary: 'Write to a group chat',
    description:
      'Under a chat key of the members there are now. Repeated with the same `clientId`, it answers the message made the first time.',
    response: { description: 'The message.', schema: groupMessageViewSchema },
    errors: {
      [HttpStatus.NOT_FOUND]: NOT_IN_GROUP,
      [HttpStatus.CONFLICT]: GROUP_STALE,
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        ATTACHMENT_INVALID:
          'A file doesn’t exist, isn’t the user’s upload for this chat, or is in a message already.',
      },
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Throttle(MESSAGE_SEND_THROTTLE)
  @Post('messages')
  async send(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: sendGroupMessageSchema }) input: SendGroupMessageInput,
  ): Promise<GroupMessageView> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.send(user, chat, input)
      : this.messages.send(user, id, input);
  }

  @ApiRoute({
    summary: 'Delete a message of a group chat',
    description:
      'For everyone; only who sent it may. Its row stays, without the ciphertext, so a device that was away learns of it; its files and reactions are deleted. Deleting it again changes nothing.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Deleted.' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...NOT_IN_GROUP,
        MESSAGE_NOT_FOUND:
          'No such message in this chat, or the user didn’t send it.',
      },
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Delete('messages/:messageId')
  async remove(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Param('messageId', { schema: messageIdParamSchema }) messageId: string,
  ): Promise<void> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.remove(user, chat, messageId)
      : this.messages.remove(user, id, messageId);
  }

  @ApiRoute({
    summary: 'React to a message of a group chat',
    description:
      'One emoji, signed and encrypted on the user’s device under a chat key of the members there are now; the server can’t read which. One reaction per person and message: another replaces it. Counts as nothing unread and is pushed to nobody; the open tabs of those who see the message hear `message_reaction`.',
    response: {
      description: 'The message’s reactions now.',
      schema: groupReactionListSchema,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: NO_MESSAGE,
      [HttpStatus.CONFLICT]: GROUP_STALE,
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Throttle(MESSAGE_SEND_THROTTLE)
  @Put('messages/:messageId/reaction')
  async react(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Param('messageId', { schema: messageIdParamSchema }) messageId: string,
    @Body({ schema: reactInGroupSchema }) input: ReactInGroupInput,
  ): Promise<GroupReactionList> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.react(user, chat, messageId, input)
      : this.reactions.react(user, id, messageId, input);
  }

  @ApiRoute({
    summary: 'Take a reaction in a group chat back',
    description: 'None to take back changes nothing.',
    response: {
      description: 'The message’s reactions now.',
      schema: groupReactionListSchema,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: NO_MESSAGE,
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Delete('messages/:messageId/reaction')
  async unreact(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Param('messageId', { schema: messageIdParamSchema }) messageId: string,
  ): Promise<GroupReactionList> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.unreact(user, chat, messageId)
      : this.reactions.unreact(user, id, messageId);
  }

  @ApiRoute({
    summary: 'Reactions to a message of a group chat',
    description:
      'What a `message_reaction` event asks the user’s device to read again.',
    response: {
      description: 'The message’s reactions.',
      schema: groupReactionListSchema,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: NO_MESSAGE,
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Get('messages/:messageId/reactions')
  async reactionsOf(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Param('messageId', { schema: messageIdParamSchema }) messageId: string,
  ): Promise<GroupReactionList> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.reactionsTo(user, chat, messageId)
      : this.reactions.list(user, id, messageId);
  }

  @ApiRoute({
    summary: 'Upload an encrypted file for a group chat',
    description:
      'As `POST /conversations/{id}/attachments`: name its `id` in `attachmentIds` of a message of this chat within a day, or it is deleted. Its key, name and type go inside the message’s ciphertext.',
    upload: {
      field: 'file',
      description:
        'The encrypted file, as the device made it: up to 25 MiB of content.',
    },
    response: {
      status: HttpStatus.CREATED,
      description: 'The stored file.',
      schema: messageAttachmentSchema,
    },
    errors: {
      [HttpStatus.BAD_REQUEST]: { FILE_REQUIRED: 'No `file` field.' },
      [HttpStatus.NOT_FOUND]: NOT_IN_GROUP,
      [HttpStatus.PAYLOAD_TOO_LARGE]: {
        ATTACHMENT_TOO_LARGE: 'The encrypted file is over 26 220 812 bytes.',
      },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        ATTACHMENT_INVALID:
          'Not an encrypted file: too short, or it doesn’t start as one does.',
      },
      [HttpStatus.BAD_GATEWAY]: {
        ...CHAT_SERVER_SILENT,
        ATTACHMENT_UNAVAILABLE:
          'The chat’s server didn’t hand the file over, or took another one.',
      },
    },
  })
  @Can.Anyone()
  @Throttle(ATTACHMENT_UPLOAD_THROTTLE)
  @UseInterceptors(AttachmentUpload)
  @Post('attachments')
  async upload(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @UploadedFile() file: UploadedBytes | undefined,
  ): Promise<MessageAttachmentView> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.filesElsewhere.upload(user, chat, file)
      : this.files.upload(user, id, file);
  }

  @ApiRoute({
    summary: 'Where to download a file of a group chat',
    description:
      'The user’s own upload, or a file of a message they see. Nothing but the link is needed to download it.',
    response: { description: 'The link.', schema: attachmentLinkSchema },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...NOT_IN_GROUP,
        ATTACHMENT_NOT_FOUND: 'No such file the user may have.',
      },
      [HttpStatus.BAD_GATEWAY]: {
        ...CHAT_SERVER_SILENT,
        ATTACHMENT_UNAVAILABLE:
          'The chat’s server didn’t hand the file over, or took another one.',
      },
    },
  })
  @Can.Anyone()
  @Get('attachments/:attachmentId')
  async file(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Param('attachmentId', { schema: attachmentIdParamSchema })
    attachmentId: string,
  ): Promise<AttachmentLink> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.filesElsewhere.link(user, chat, attachmentId)
      : this.files.link(user, id, attachmentId);
  }

  @ApiRoute({
    summary: 'Mark a group chat read up to a message',
    response: { status: HttpStatus.NO_CONTENT, description: 'Saved.' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...NOT_IN_GROUP,
        MESSAGE_NOT_FOUND: 'No such message the user sees in it.',
      },
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Post('read')
  async read(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: markReadSchema }) input: MarkReadInput,
  ): Promise<void> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.markRead(user, chat, input)
      : this.messages.markRead(user, id, input);
  }
}
