import { SERVER_BLOCKED } from '../federation/remote-actors.js';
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
import { ApiRoute } from '../openapi/api-route.js';
import {
  ATTACHMENT_UPLOAD_THROTTLE,
  CONVERSATION_OPEN_THROTTLE,
  MESSAGE_SEND_THROTTLE,
} from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import {
  AttachmentUpload,
  type UploadedBytes,
} from './attachment-upload.interceptor.js';
import {
  NOT_AVAILABLE,
  PERSON_NOT_FOUND,
  PERSON_SELF,
  PROFILE_NOT_FEDERATED,
  REMOTE_UNREACHABLE,
} from './e2ee-keys.controller.js';
import {
  type AddKeyInput,
  addKeySchema,
  attachmentIdParamSchema,
  conversationIdParamSchema,
  type ConversationListQuery,
  conversationListQuerySchema,
  type MarkReadInput,
  markReadSchema,
  messageIdParamSchema,
  type MessagePageQuery,
  messagePageQuerySchema,
  type OpenConversationInput,
  openConversationSchema,
  type ReactToMessageInput,
  reactToMessageSchema,
  type SendMessageInput,
  sendMessageSchema,
} from './message.schemas.js';
import {
  type AttachmentLink,
  attachmentLinkSchema,
  type ChatKeyList,
  chatKeyListSchema,
  type ChatKeyView,
  chatKeyViewSchema,
  type ConversationPage,
  conversationPageSchema,
  type ConversationView,
  conversationViewSchema,
  type MessageAttachmentView,
  messageAttachmentSchema,
  type MessagePage,
  messagePageSchema,
  type MessageReactionList,
  messageReactionListSchema,
  type MessageView,
  messageViewSchema,
  type UnreadMessages,
  unreadMessagesSchema,
} from './message.views.js';
import { MessagesService } from './messages.service.js';

const CONVERSATION_NOT_FOUND = {
  CONVERSATION_NOT_FOUND: 'No such conversation, or the user is not in it.',
};
const REQUEST_NOT_YOURS = {
  FORBIDDEN: 'The user sent this request themselves.',
};
const FILES_REFUSED = {
  MESSAGES_BLOCKED_BY_YOU: 'The user blocked the other person.',
  CHAT_REQUEST_NO_FILES:
    'The conversation is a request that still waits: files come once it is accepted.',
};
const SETUP_REQUIRED = {
  E2EE_SETUP_REQUIRED: 'The user hasn’t turned encrypted messages on.',
};
const KEY_VERSION_STALE = {
  E2EE_KEY_VERSION_STALE:
    'The chat key is for keys one of the two people has replaced. Read the other person’s record again (`GET /e2ee/keys/{handle}`), make a new chat key and send again.',
};

/** A 200 with the same body as the 201: nothing new was made. */
const again = (body: unknown) => Response.json(body, { status: HttpStatus.OK });

/**
 * The signed-in user's encrypted conversations. Everything in them is
 * encrypted and decrypted on people's devices; the server keeps
 * ciphertext, in order, and says who may write to whom.
 */
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly messages: MessagesService) {}

  @ApiRoute({
    summary: 'The user’s conversations',
    description:
      'Newest activity first. Chats and the requests that wait for the user are two lists, asked for separately. A conversation is in a list once it has a message the user sees.',
    response: {
      description: 'A page of conversations.',
      schema: conversationPageSchema,
    },
  })
  @Can.Anyone()
  @Get()
  list(
    @Query({ schema: conversationListQuerySchema })
    query: ConversationListQuery,
    @CurrentUser() user: User,
  ): Promise<ConversationPage> {
    return this.messages.list(user, query);
  }

  @ApiRoute({
    summary: 'Open the conversation with someone',
    description:
      'Answers the user’s conversation with that person, making it if there is none: accepted between friends, a request of the user’s otherwise. Anyone may write to anyone who has turned encrypted messages on.',
    response: {
      description: 'The conversation.',
      schema: conversationViewSchema,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...PERSON_NOT_FOUND,
        E2EE_NOT_AVAILABLE: `For a new conversation: ${NOT_AVAILABLE[0].toLowerCase()}${NOT_AVAILABLE.slice(1)}`,
      },
      [HttpStatus.CONFLICT]: SETUP_REQUIRED,
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        ...PERSON_SELF,
        MESSAGES_PROFILE_NOT_FEDERATED: `For a new conversation: ${PROFILE_NOT_FEDERATED.MESSAGES_PROFILE_NOT_FEDERATED[0].toLowerCase()}${PROFILE_NOT_FEDERATED.MESSAGES_PROFILE_NOT_FEDERATED.slice(1)}`,
      },
      [HttpStatus.FORBIDDEN]: SERVER_BLOCKED,
      [HttpStatus.BAD_GATEWAY]: REMOTE_UNREACHABLE,
    },
  })
  @Can.Anyone()
  @Throttle(CONVERSATION_OPEN_THROTTLE)
  @Post()
  open(
    @Body({ schema: openConversationSchema }) input: OpenConversationInput,
    @CurrentUser() user: User,
  ): Promise<ConversationView> {
    return this.messages.open(user, input.handle);
  }

  @ApiRoute({
    summary: 'How much the user hasn’t read',
    description: 'For the badges.',
    response: { description: 'The counts.', schema: unreadMessagesSchema },
  })
  @Can.Anyone()
  @Get('unread-count')
  unread(@CurrentUser() user: User): Promise<UnreadMessages> {
    return this.messages.unread(user);
  }

  @ApiRoute({
    summary: 'One conversation',
    description:
      'As the lists show it, also before it has a message: for a link to it, or a notification.',
    response: {
      description: 'The conversation.',
      schema: conversationViewSchema,
    },
    errors: { [HttpStatus.NOT_FOUND]: CONVERSATION_NOT_FOUND },
  })
  @Can.Anyone()
  @Get(':id')
  one(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<ConversationView> {
    return this.messages.one(user, id);
  }

  @ApiRoute({
    summary: 'Accept a request',
    description:
      'For who the request was sent to, also after they declined it: both then write freely. Answering a request accepts it too, and so does becoming friends. A conversation that is accepted already is answered as it is.',
    response: {
      description: 'The conversation, accepted.',
      schema: conversationViewSchema,
    },
    errors: {
      [HttpStatus.FORBIDDEN]: REQUEST_NOT_YOURS,
      [HttpStatus.NOT_FOUND]: CONVERSATION_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Post(':id/accept')
  accept(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<ConversationView> {
    return this.messages.accept(user, id);
  }

  @ApiRoute({
    summary: 'Decline a request',
    description:
      'For who the request was sent to. It leaves their lists with its messages, for good; who asked is not told, and nothing they send afterwards arrives. Only the user reopens it, by writing to them or accepting it after all. Declining it again changes nothing.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Declined.' },
    errors: {
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN:
          'The user sent this request themselves, or the conversation is accepted already.',
      },
      [HttpStatus.NOT_FOUND]: CONVERSATION_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Post(':id/decline')
  decline(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.messages.decline(user, id);
  }

  @ApiRoute({
    summary: 'The chat keys of a conversation',
    description:
      'Every chat key envelope, with its creator’s key record of the version it is signed under, and the user’s trust marks about the other person. A device verifies each envelope under a record it goes by, opens its own wrap, and decrypts the messages that name the key. A conversation gets a new key when either person starts over with new keys; the old ones stay, for the history. With a person on another server, keys their messages or reactions name that are not here yet (`missingKeyIds`) are asked of that server first, a few at a time and for 5 seconds at most: ask again while any is listed.',
    response: { description: 'The keys.', schema: chatKeyListSchema },
    errors: { [HttpStatus.NOT_FOUND]: CONVERSATION_NOT_FOUND },
  })
  @Can.Anyone()
  @Get(':id/keys')
  keys(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<ChatKeyList> {
    return this.messages.keys(user, id);
  }

  @ApiRoute({
    summary: 'Add a chat key',
    description:
      'A new chat key made on the user’s device: wrapped to the current keys of both people and signed. The server checks what the envelope says, not what it seals. The current keys of a person on another server are those their server answered within the last five minutes: it is asked again first when what is kept here is older.',
    response: {
      status: HttpStatus.CREATED,
      description: 'Stored.',
      schema: chatKeyViewSchema,
      also: {
        status: HttpStatus.OK,
        description:
          'A key with this id is in the conversation already: that one, unchanged.',
      },
    },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...CONVERSATION_NOT_FOUND,
        E2EE_NOT_AVAILABLE:
          'This server has no key record of the other person.',
      },
      [HttpStatus.CONFLICT]: {
        ...SETUP_REQUIRED,
        E2EE_KEY_VERSION_STALE:
          'A wrap names a key version that isn’t that person’s current one: read their record again and make the key for it. Or the user made it under keys they replaced on another device: this device must open their messages with the new ones.',
      },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        CHAT_KEY_INVALID:
          'The envelope isn’t the user’s own, names a key version they never had, isn’t for the conversation’s two people, or its key id belongs to another conversation.',
        ...PROFILE_NOT_FEDERATED,
      },
      [HttpStatus.FORBIDDEN]: SERVER_BLOCKED,
      [HttpStatus.BAD_GATEWAY]: {
        SERVER_UNREACHABLE:
          'The other person’s server didn’t answer for their key record, and none is kept here.',
      },
    },
  })
  @Can.Anyone()
  @Throttle(MESSAGE_SEND_THROTTLE)
  @Post(':id/keys')
  async addKey(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @Body({ schema: addKeySchema }) input: AddKeyInput,
    @CurrentUser() user: User,
  ): Promise<ChatKeyView | Response> {
    const { key, created } = await this.messages.addKey(user, id, input);
    return created ? key : again(key);
  }

  @ApiRoute({
    summary: 'Messages of a conversation',
    description:
      'Rows of ciphertext, newest first: from the newest, or before `before` to load upwards. With `after`, oldest first: what a device missed while away. A deleted message is still listed, with no ciphertext. With a person on another server, a request without `before` first asks that server for what it sent and never delivered, once a minute at most and for 5 seconds at most; what comes later shows with the next request.',
    response: { description: 'A page of messages.', schema: messagePageSchema },
    errors: { [HttpStatus.NOT_FOUND]: CONVERSATION_NOT_FOUND },
  })
  @Can.Anyone()
  @Get(':id/messages')
  page(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @Query({ schema: messagePageQuerySchema }) query: MessagePageQuery,
    @CurrentUser() user: User,
  ): Promise<MessagePage> {
    return this.messages.page(user, id, query);
  }

  @ApiRoute({
    summary: 'Send a message',
    description:
      'Stores a message encrypted on the user’s device. Safe to repeat: the same `clientId` again answers the message it made the first time, whatever else is sent with it. In a request the user sent that still waits: up to 5 messages, and no files. A refusal is never because of what the other person did: someone who blocked the user, or declined their request, is not told apart from someone who just hasn’t answered.',
    response: {
      status: HttpStatus.CREATED,
      description: 'The stored message.',
      schema: messageViewSchema,
      also: {
        status: HttpStatus.OK,
        description:
          'This `clientId` was sent before: the message it made then, unchanged.',
      },
    },
    errors: {
      [HttpStatus.NOT_FOUND]: CONVERSATION_NOT_FOUND,
      [HttpStatus.FORBIDDEN]: {
        MESSAGES_BLOCKED_BY_YOU: 'The user blocked the other person.',
        CHAT_REQUEST_LIMIT:
          'The user’s request has its 5 messages and no answer yet.',
        CHAT_REQUEST_NO_FILES:
          'Files can’t be sent until the other person answers the request.',
        CHAT_RETENTION_REQUEST:
          '`retention` was given in a request that still waits for an answer.',
      },
      [HttpStatus.CONFLICT]: { ...SETUP_REQUIRED, ...KEY_VERSION_STALE },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        CHAT_KEY_UNKNOWN: '`keyId` names no chat key of this conversation.',
        ATTACHMENT_INVALID:
          'A file doesn’t exist, isn’t the user’s upload for this conversation, or is in a message already.',
        ...PROFILE_NOT_FEDERATED,
      },
    },
  })
  @Can.Anyone()
  @Throttle(MESSAGE_SEND_THROTTLE)
  @Post(':id/messages')
  async send(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @Body({ schema: sendMessageSchema }) input: SendMessageInput,
    @CurrentUser() user: User,
  ): Promise<MessageView | Response> {
    const { message, created } = await this.messages.send(user, id, input);
    return created ? message : again(message);
  }

  @ApiRoute({
    summary: 'Upload an encrypted file',
    description:
      'A file the user’s device encrypted under a key of its own, for a message it is about to send: name its `id` in `attachmentIds` of that message within a day, or it is deleted. The file’s key, name and type go inside the message’s ciphertext; the server gets bytes it can’t read, and checks only their size and how they start.',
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
      [HttpStatus.FORBIDDEN]: FILES_REFUSED,
      [HttpStatus.NOT_FOUND]: CONVERSATION_NOT_FOUND,
      [HttpStatus.PAYLOAD_TOO_LARGE]: {
        ATTACHMENT_TOO_LARGE: 'The encrypted file is over 26 220 812 bytes.',
      },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        ATTACHMENT_INVALID:
          'Not an encrypted file: too short, or it doesn’t start as one does.',
      },
    },
  })
  @Can.Anyone()
  @Throttle(ATTACHMENT_UPLOAD_THROTTLE)
  @UseInterceptors(AttachmentUpload)
  @Post(':id/attachments')
  upload(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @UploadedFile() file: UploadedBytes | undefined,
    @CurrentUser() user: User,
  ): Promise<MessageAttachmentView> {
    return this.messages.upload(user, id, file);
  }

  @ApiRoute({
    summary: 'Where to download a file',
    description:
      'For a file of a message the user sees, or an upload of their own. The link needs nothing else, also no token: what it answers is ciphertext, under a random address, always on this server: a file from a person on another server is fetched from there when it is first asked for, and kept. A file of a deleted message is gone.',
    response: { description: 'The link.', schema: attachmentLinkSchema },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...CONVERSATION_NOT_FOUND,
        ATTACHMENT_NOT_FOUND:
          'No such file in this conversation, or it is in no message the user sees.',
      },
      [HttpStatus.BAD_GATEWAY]: {
        ATTACHMENT_UNAVAILABLE:
          'The file is on the other person’s server, which didn’t hand it over, or not as its message announced it; or the user’s profile is hidden from other servers, so nothing is asked of them.',
      },
    },
  })
  @Can.Anyone()
  @Get(':id/attachments/:attachmentId')
  attachmentLink(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @Param('attachmentId', { schema: attachmentIdParamSchema })
    attachmentId: string,
    @CurrentUser() user: User,
  ): Promise<AttachmentLink> {
    return this.messages.attachmentLink(user, id, attachmentId);
  }

  @ApiRoute({
    summary: 'Delete a message',
    description:
      'For both people; only who sent it may. Its row stays, without the ciphertext, so a device that was away learns of it; its files are deleted. Deleting it again changes nothing.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Deleted.' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...CONVERSATION_NOT_FOUND,
        MESSAGE_NOT_FOUND:
          'No such message in this conversation, or the user didn’t send it.',
      },
    },
  })
  @Can.Anyone()
  @Delete(':id/messages/:messageId')
  remove(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @Param('messageId', { schema: messageIdParamSchema }) messageId: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.messages.remove(user, id, messageId);
  }

  @ApiRoute({
    summary: 'React to a message',
    description:
      'One emoji, encrypted on the user’s device under the chat key it sends with now; the server can’t read which. One reaction per person and message: another replaces it. Only in a chat both people took up. Counts as nothing unread and is pushed to nobody; both people’s open tabs hear `message_reaction`.',
    response: {
      description: 'The message’s reactions now.',
      schema: messageReactionListSchema,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...CONVERSATION_NOT_FOUND,
        MESSAGE_NOT_FOUND:
          'No such message in this conversation, or it was deleted.',
      },
      [HttpStatus.FORBIDDEN]: {
        MESSAGE_REACTION_REFUSED:
          'The chat is a request no one answered yet, or the user blocked the other person.',
      },
      [HttpStatus.CONFLICT]: { ...SETUP_REQUIRED, ...KEY_VERSION_STALE },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        CHAT_KEY_UNKNOWN: '`keyId` names no chat key of this conversation.',
        ...PROFILE_NOT_FEDERATED,
      },
    },
  })
  @Can.Anyone()
  @Throttle(MESSAGE_SEND_THROTTLE)
  @Put(':id/messages/:messageId/reaction')
  react(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @Param('messageId', { schema: messageIdParamSchema }) messageId: string,
    @Body({ schema: reactToMessageSchema }) input: ReactToMessageInput,
    @CurrentUser() user: User,
  ): Promise<MessageReactionList> {
    return this.messages.react(user, id, messageId, input);
  }

  @ApiRoute({
    summary: 'Take a reaction back',
    description:
      'The user’s reaction to the message goes, for both people. None to take back changes nothing.',
    response: {
      description: 'The message’s reactions now.',
      schema: messageReactionListSchema,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...CONVERSATION_NOT_FOUND,
        MESSAGE_NOT_FOUND:
          'No such message in this conversation, or it was deleted.',
      },
    },
  })
  @Can.Anyone()
  @Delete(':id/messages/:messageId/reaction')
  unreact(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @Param('messageId', { schema: messageIdParamSchema }) messageId: string,
    @CurrentUser() user: User,
  ): Promise<MessageReactionList> {
    return this.messages.unreact(user, id, messageId);
  }

  @ApiRoute({
    summary: 'Reactions to a message',
    description:
      'What the user’s device decrypts to show them; what a `message_reaction` event asks it to read again.',
    response: {
      description: 'The message’s reactions.',
      schema: messageReactionListSchema,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...CONVERSATION_NOT_FOUND,
        MESSAGE_NOT_FOUND:
          'No such message in this conversation, or it was deleted.',
      },
    },
  })
  @Can.Anyone()
  @Get(':id/messages/:messageId/reactions')
  reactions(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @Param('messageId', { schema: messageIdParamSchema }) messageId: string,
    @CurrentUser() user: User,
  ): Promise<MessageReactionList> {
    return this.messages.reactionsOf(user, id, messageId);
  }

  @ApiRoute({
    summary: 'Mark a conversation read',
    description:
      'Up to a message, on all of the user’s devices. It never moves backwards. The other person is not told.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Marked.' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...CONVERSATION_NOT_FOUND,
        MESSAGE_NOT_FOUND: 'No such message in this conversation.',
      },
    },
  })
  @Can.Anyone()
  @Post(':id/read')
  markRead(
    @Param('id', { schema: conversationIdParamSchema }) id: string,
    @Body({ schema: markReadSchema }) input: MarkReadInput,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.messages.markRead(user, id, input);
  }
}
