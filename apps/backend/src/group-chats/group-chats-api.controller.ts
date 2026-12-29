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
  Req,
  Res,
  type StreamableFile,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Actor } from '../actors/actor.entity.js';
import { AppException } from '../common/app.exception.js';
import {
  type AccountRecordInput,
  accountRecordSchema,
} from '../e2ee/e2ee.schemas.js';
import { SignedRequests } from '../federation/signed-requests.js';
import { OpaqueFiles } from '../media/opaque-files.js';
import {
  attachmentIdParamSchema,
  type MarkReadInput,
  markReadSchema,
  messageIdParamSchema,
  type MessagePageQuery,
  messagePageQuerySchema,
} from '../messages/message.schemas.js';
import {
  type MessageAttachmentView,
  messageAttachmentSchema,
} from '../messages/message.views.js';
import { ApiRoute } from '../openapi/api-route.js';
import { GROUP_CHATS_API_THROTTLE } from '../rate-limit/rate-limit.module.js';
import { SignerLimits } from '../rate-limit/signer-limits.js';
import {
  type GroupStandingAnswer,
  groupStandingAnswerSchema,
  saidAtSchema,
} from './group-chat-notice.js';
import {
  chatIdParamSchema,
  type GroupKeyInput,
  groupKeySchema,
  type GroupKeysQuery,
  groupKeysQuerySchema,
  type GroupNotificationsInput,
  groupNotificationsSchema,
  type GroupRecordsInput,
  groupRecordsSchema,
  type LeaveGroupInput,
  leaveGroupSchema,
  type PutGroupProfileInput,
  putGroupProfileSchema,
  type ReactInGroupInput,
  reactInGroupSchema,
  type SendGroupMessageInput,
  sendGroupMessageSchema,
  type SentGroupFileInput,
  sentGroupFileSchema,
} from './group-chat.schemas.js';
import {
  groupChatDetailsSchema,
  groupChatListSchema,
  groupChatViewSchema,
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
  GROUP_KEY_INVALID,
  GROUP_STALE,
  NOT_IN_GROUP,
} from './group-chats.controller.js';
import { GroupChatsApiService, viewerOf } from './group-chats-api.service.js';
import { GroupChatsService } from './group-chats.service.js';
import { GroupFiles } from './group-files.service.js';
import { GroupMessagesService } from './group-messages.service.js';
import { GroupReactions } from './group-reactions.service.js';

const BETWEEN_SERVERS =
  'For other Pletyvo servers, not for the web app (docs/urls.md): the request carries an HTTP Signature by the key of the person who asks, as their server signs it; a POST or PUT covers its body with its digest. Otherwise as the route of the same name under `/api/v1/group-chats`, whose answer their server hands on.';
const SIGNED = {
  [HttpStatus.UNAUTHORIZED]: {
    SIGNATURE_REQUIRED:
      'The request has no valid HTTP Signature by a person of another server, with an address.',
  },
};
const NOT_IN = { [HttpStatus.NOT_FOUND]: NOT_IN_GROUP };
const NO_MESSAGE = {
  [HttpStatus.NOT_FOUND]: {
    ...NOT_IN_GROUP,
    MESSAGE_NOT_FOUND:
      'No such message the person sees in it, or it was deleted.',
  },
};
const NO_FILE = {
  [HttpStatus.NOT_FOUND]: {
    ...NOT_IN_GROUP,
    ATTACHMENT_NOT_FOUND: 'No such file the person may have.',
  },
};
const STALE = { [HttpStatus.CONFLICT]: GROUP_STALE };

const at = saidAtSchema;
const listAnswerSchema = groupChatListSchema
  .extend({ at })
  .meta({ id: 'GroupChatListAnswer' });
const detailsAnswerSchema = groupChatDetailsSchema
  .extend({ at })
  .meta({ id: 'GroupChatDetailsAnswer' });
const joinAnswerSchema = z
  .object({ at, chat: groupChatViewSchema })
  .meta({ id: 'GroupChatAnswer' });

const fileSizeSchema = z
  .object({ size: z.int().describe('Its encrypted size, in bytes.') })
  .meta({ id: 'GroupChatFile' });

/**
 * The API between Pletyvo servers for people of other servers in group
 * chats of this one (docs/urls.md, docs/guide/federation.md): their server
 * relays what they ask, signed with their key, and this server, the
 * group's authority, treats them as its own people. Making a group,
 * inviting and deleting are not here: an owner is on their group's server.
 * Nothing in it may be kept by a shared cache.
 */
@Throttle(GROUP_CHATS_API_THROTTLE)
@Controller({ path: 'group-chats-api', version: VERSION_NEUTRAL })
export class GroupChatsApiController {
  constructor(
    private readonly signed: SignedRequests,
    private readonly api: GroupChatsApiService,
    private readonly chats: GroupChatsService,
    private readonly chatKeys: GroupChatKeys,
    private readonly messages: GroupMessagesService,
    private readonly reactions: GroupReactions,
    private readonly files: GroupFiles,
    private readonly opaque: OpaqueFiles,
    private readonly limits: SignerLimits,
  ) {}

  @ApiRoute({
    summary: 'A person’s new keys, for another server',
    description: `${BETWEEN_SERVERS} Theirs took over since they joined group chats here: that takes them out of those, as anyone.`,
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Kept.' },
    errors: {
      ...SIGNED,
      [HttpStatus.BAD_REQUEST]: {
        E2EE_RECORD_INVALID: 'It names someone else than who signed.',
      },
      [HttpStatus.NOT_FOUND]: {
        GROUP_CHAT_UNAVAILABLE: 'The person is in no group chat here.',
      },
    },
  })
  @Put('record')
  async record(
    @Body({ schema: accountRecordSchema }) record: AccountRecordInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.api.replaceRecord(await this.signer(req, res), record);
  }

  @ApiRoute({
    summary: 'A person’s group chats here, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: {
      description: 'All of them, the latest active first.',
      schema: listAnswerSchema,
    },
    errors: SIGNED,
  })
  @Get('chats')
  async list(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<z.infer<typeof listAnswerSchema>> {
    const viewer = viewerOf(await this.signer(req, res));
    return this.api.stamped(() => this.chats.list(viewer));
  }

  @ApiRoute({
    summary: 'A group chat and its people, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: { description: 'The chat.', schema: detailsAnswerSchema },
    errors: { ...SIGNED, ...NOT_IN },
  })
  @Get('chats/:id')
  async details(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<z.infer<typeof detailsAnswerSchema>> {
    const viewer = viewerOf(await this.signer(req, res));
    return this.api.stamped(() => this.chats.details(viewer, id));
  }

  @ApiRoute({
    summary: 'Join a group chat, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: { description: 'The chat.', schema: joinAnswerSchema },
    errors: { ...SIGNED, ...NOT_IN },
  })
  @Post('chats/:id/join')
  async join(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<z.infer<typeof joinAnswerSchema>> {
    const viewer = viewerOf(await this.signer(req, res));
    await this.chats.join(viewer, id);
    return this.api.stamped(async () => {
      const { chat } = await this.chats.details(viewer, id);
      return { chat };
    });
  }

  @ApiRoute({
    summary: 'Leave a group chat or decline an invitation, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Gone.' },
    errors: { ...SIGNED, ...NOT_IN, ...STALE },
  })
  @Post('chats/:id/departures')
  async depart(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: leaveGroupSchema }) { proof }: LeaveGroupInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.api.depart(await this.signer(req, res), id, proof);
  }

  @ApiRoute({
    summary: 'Mute or unmute a group chat, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: {
      description: 'Where the person stands now.',
      schema: groupStandingAnswerSchema,
    },
    errors: { ...SIGNED, ...NOT_IN },
  })
  @Put('chats/:id/notifications')
  async notifications(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: groupNotificationsSchema }) input: GroupNotificationsInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GroupStandingAnswer> {
    return this.api.notifications(await this.signer(req, res), id, input);
  }

  @ApiRoute({
    summary: 'Mark a group chat read, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: {
      description: 'Where the person stands now.',
      schema: groupStandingAnswerSchema,
    },
    errors: { ...SIGNED, ...NO_MESSAGE },
  })
  @Post('chats/:id/read')
  async read(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: markReadSchema }) input: MarkReadInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GroupStandingAnswer> {
    return this.api.read(await this.signer(req, res), id, input);
  }

  @ApiRoute({
    summary: 'Chat keys of a group chat, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: { description: 'The keys.', schema: groupKeyListSchema },
    errors: { ...SIGNED, ...NOT_IN },
  })
  @Get('chats/:id/keys')
  async keys(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Query({ schema: groupKeysQuerySchema }) { ids }: GroupKeysQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GroupKeyList> {
    return this.chatKeys.list(viewerOf(await this.signer(req, res)), id, ids);
  }

  @ApiRoute({
    summary: 'Add a chat key to a group chat, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Stored.' },
    errors: {
      ...SIGNED,
      ...NOT_IN,
      ...STALE,
      [HttpStatus.UNPROCESSABLE_ENTITY]: GROUP_KEY_INVALID,
    },
  })
  @Post('chats/:id/keys')
  async addKey(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: groupKeySchema }) input: GroupKeyInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const signer = await this.signer(req, res);
    await this.limits.messages(signer);
    await this.chatKeys.add(viewerOf(signer), id, input);
  }

  @ApiRoute({
    summary: 'The name and picture of a group chat, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: {
      description: 'The newest the person can open.',
      schema: groupProfileViewSchema,
    },
    errors: { ...SIGNED, ...NOT_IN },
  })
  @Get('chats/:id/profile')
  async profile(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GroupProfileView> {
    return this.chatKeys.profile(viewerOf(await this.signer(req, res)), id);
  }

  @ApiRoute({
    summary: 'The same name under another chat key, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Stored.' },
    errors: {
      ...SIGNED,
      [HttpStatus.FORBIDDEN]: { FORBIDDEN: 'Only the owner renames.' },
      ...NOT_IN,
      ...STALE,
    },
  })
  @Put('chats/:id/profile')
  async putProfile(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: putGroupProfileSchema }) input: PutGroupProfileInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const signer = await this.signer(req, res);
    await this.limits.messages(signer);
    await this.chatKeys.putProfile(viewerOf(signer), id, input);
  }

  @ApiRoute({
    summary: 'Key records of a group chat’s people, for another server',
    description: `${BETWEEN_SERVERS} The marks are the person’s server’s to add.`,
    access: 'public',
    response: { description: 'The records.', schema: groupRecordListSchema },
    errors: { ...SIGNED, ...NOT_IN },
  })
  @Post('chats/:id/records')
  async records(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: groupRecordsSchema }) input: GroupRecordsInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GroupRecordList> {
    return this.chatKeys.records(
      viewerOf(await this.signer(req, res)),
      id,
      input,
    );
  }

  @ApiRoute({
    summary: 'Messages of a group chat, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: { description: 'A page.', schema: groupMessagePageSchema },
    errors: { ...SIGNED, ...NOT_IN },
  })
  @Get('chats/:id/messages')
  async page(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Query({ schema: messagePageQuerySchema }) query: MessagePageQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GroupMessagePage> {
    return this.messages.page(viewerOf(await this.signer(req, res)), id, query);
  }

  @ApiRoute({
    summary: 'Send a message to a group chat, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: { description: 'The message.', schema: groupMessageViewSchema },
    errors: {
      ...SIGNED,
      ...NOT_IN,
      ...STALE,
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        ATTACHMENT_INVALID:
          'A file is not the person’s upload for this chat, or another message has it.',
      },
    },
  })
  @Post('chats/:id/messages')
  async send(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: sendGroupMessageSchema }) input: SendGroupMessageInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GroupMessageView> {
    const signer = await this.signer(req, res);
    await this.limits.messages(signer);
    return this.messages.send(viewerOf(signer), id, input);
  }

  @ApiRoute({
    summary: 'Delete one’s own message in a group chat, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Deleted.' },
    errors: { ...SIGNED, ...NO_MESSAGE },
  })
  @Delete('chats/:id/messages/:messageId')
  async remove(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Param('messageId', { schema: messageIdParamSchema }) messageId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.messages.remove(
      viewerOf(await this.signer(req, res)),
      id,
      messageId,
    );
  }

  @ApiRoute({
    summary: 'React to a message of a group chat, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: {
      description: 'The message’s reactions.',
      schema: groupReactionListSchema,
    },
    errors: { ...SIGNED, ...NO_MESSAGE, ...STALE },
  })
  @Put('chats/:id/messages/:messageId/reaction')
  async react(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Param('messageId', { schema: messageIdParamSchema }) messageId: string,
    @Body({ schema: reactInGroupSchema }) input: ReactInGroupInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GroupReactionList> {
    const signer = await this.signer(req, res);
    await this.limits.messages(signer);
    return this.reactions.react(viewerOf(signer), id, messageId, input);
  }

  @ApiRoute({
    summary: 'Take a reaction back in a group chat, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: {
      description: 'The message’s reactions.',
      schema: groupReactionListSchema,
    },
    errors: { ...SIGNED, ...NO_MESSAGE },
  })
  @Delete('chats/:id/messages/:messageId/reaction')
  async unreact(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Param('messageId', { schema: messageIdParamSchema }) messageId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GroupReactionList> {
    return this.reactions.unreact(
      viewerOf(await this.signer(req, res)),
      id,
      messageId,
    );
  }

  @ApiRoute({
    summary: 'The reactions to a message of a group chat, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: {
      description: 'The reactions.',
      schema: groupReactionListSchema,
    },
    errors: { ...SIGNED, ...NO_MESSAGE },
  })
  @Get('chats/:id/messages/:messageId/reactions')
  async reactionsTo(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Param('messageId', { schema: messageIdParamSchema }) messageId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GroupReactionList> {
    return this.reactions.list(
      viewerOf(await this.signer(req, res)),
      id,
      messageId,
    );
  }

  @ApiRoute({
    summary: 'Hand a group chat an encrypted file, for another server',
    description: `${BETWEEN_SERVERS} This server fetches the file from the person's at once, at \`/e2ee/files/{id}\`, signed by the group's owner, and answers the id it has here.`,
    access: 'public',
    response: {
      status: HttpStatus.CREATED,
      description: 'The stored file.',
      schema: messageAttachmentSchema,
    },
    errors: {
      ...SIGNED,
      ...NOT_IN,
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        ATTACHMENT_INVALID:
          'The person’s server has no such file of that size, or it is no encrypted file.',
      },
      [HttpStatus.BAD_GATEWAY]: {
        SERVER_UNREACHABLE: 'The person’s server didn’t answer for the file.',
      },
    },
  })
  @Post('chats/:id/attachments')
  async upload(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: sentGroupFileSchema }) input: SentGroupFileInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MessageAttachmentView> {
    return this.api.upload(await this.signer(req, res), id, input);
  }

  @ApiRoute({
    summary: 'Whether a person may have a file, for another server',
    description: `${BETWEEN_SERVERS} Asked before handing them the copy that server has.`,
    access: 'public',
    response: { description: 'They may.', schema: fileSizeSchema },
    errors: { ...SIGNED, ...NO_FILE },
  })
  @Get('chats/:id/attachments/:attachmentId')
  async file(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Param('attachmentId', { schema: attachmentIdParamSchema })
    attachmentId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ size: number }> {
    const { byteSize } = await this.files.find(
      viewerOf(await this.signer(req, res)),
      id,
      attachmentId,
    );
    return { size: byteSize };
  }

  @ApiRoute({
    summary: 'An encrypted file of a group chat, for another server',
    description: BETWEEN_SERVERS,
    access: 'public',
    response: {
      description: 'The ciphertext.',
      contentType: 'application/octet-stream',
    },
    errors: { ...SIGNED, ...NO_FILE },
  })
  @Get('chats/:id/attachments/:attachmentId/content')
  async content(
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Param('attachmentId', { schema: attachmentIdParamSchema })
    attachmentId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | undefined> {
    const { storageKey } = await this.files.find(
      viewerOf(await this.signer(req, res)),
      id,
      attachmentId,
    );
    return this.opaque.serve(storageKey, req, res, 'private');
  }

  /**
   * The person of another server who signed the request, or a 401. The
   * answer, whatever it will be, is marked as for them alone first.
   */
  private async signer(req: Request, res: Response): Promise<Actor> {
    res.setHeader('Cache-Control', 'private, no-store');
    const signer = await this.signed.person(req);
    if (!signer)
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'SIGNATURE_REQUIRED',
        'errors.federation.signatureRequired',
      );
    return signer;
  }
}
