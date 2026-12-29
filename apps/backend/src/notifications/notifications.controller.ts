import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentSession, CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { z } from 'zod';
import { ApiRoute } from '../openapi/api-route.js';
import type { User } from '../users/user.entity.js';
import {
  notificationIdParamSchema,
  type NotificationsQuery,
  notificationsQuerySchema,
  type ReadAllInput,
  readAllSchema,
  type UpdateNotificationSettingsInput,
  updateNotificationSettingsSchema,
} from './notification.schemas.js';
import {
  type NotificationPage,
  notificationPageSchema,
  type NotificationSettingsView,
  notificationSettingsSchema,
  type UnreadCount,
  unreadCountSchema,
} from './notification.views.js';
import { NotificationsService } from './notifications.service.js';

/** What the stream reads of the access token's claims (verified by then): when it expires. */
const expirySchema = z.object({ exp: z.number().int() });

const NOT_FOUND = {
  [HttpStatus.NOT_FOUND]: {
    NOTIFICATION_NOT_FOUND: 'No such notification of the user.',
  },
};

/** The signed-in user's notifications. */
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @ApiRoute({
    summary: "The signed-in user's notifications",
    description:
      'Likes and reposts of one post show as one line, with up to three of the people; everything else as a line of its own.',
    response: {
      description: 'A page of notifications.',
      schema: notificationPageSchema,
    },
  })
  @Can.Anyone()
  @Get()
  list(
    @Query({ schema: notificationsQuerySchema }) query: NotificationsQuery,
    @CurrentUser() user: User,
  ): Promise<NotificationPage> {
    return this.notifications.list(user, query);
  }

  @ApiRoute({
    summary: 'How many notifications are unread',
    response: { description: 'The count.', schema: unreadCountSchema },
  })
  @Can.Anyone()
  @Get('unread-count')
  unreadCount(@CurrentUser() user: User): Promise<UnreadCount> {
    return this.notifications.unreadCount(user);
  }

  @ApiRoute({
    summary: 'Live notifications',
    description: [
      'Server-Sent Events, with the access token in the `Authorization` header (read it with `fetch`; `EventSource` can’t send it):',
      '',
      '- `notification`: a new notification, as the `Notification` line of the list it is now in.',
      '- `read`: another tab read (`id`: that line, up to it) or read everything up to `upTo`.',
      '- `dismissed`: another tab dismissed the line `id`: take it off the list, and ask `unread-count` again.',
      '- `removed`: notifications were taken back (a request withdrawn, a post deleted), or hidden or shown again (requests to join, to who stopped or started moderating a group): ask `unread-count` and the list again.',
      '',
      'And what changed in the user’s encrypted conversations, as ids to ask the conversations API with (never anything of a message):',
      '',
      '- `message`: `conversationId` has the new message `messageId`, from the other person or from another tab of the user’s.',
      '- `message_deleted`: the message `messageId` of `conversationId` was deleted.',
      '- `message_reaction`: someone reacted to the message `messageId` of `conversationId`, changed or took back their reaction: ask for its reactions again.',
      '- `chat_key`: `conversationId` has one more chat key, `keyId`.',
      '- `group_chat`: the user was invited to the group chat `conversationId`, or the members or the name of it changed, or the user’s own settings in it; or they are not in it any more. The other events name a group chat in `conversationId` too.',
      '- `chat_request`: someone who needs the user’s consent wrote to them for the first time, in `conversationId`.',
      '- `chat_accepted`: the request `conversationId`, the user’s own or one to them, was accepted and is a chat now.',
      '- `messages_read`: another tab read `conversationId` up to the message `upTo`.',
      '',
      'A comment line comes every 25 seconds. The stream ends when the access token expires: sign in again with a fresh one, then ask `unread-count` (and the conversations’ own) for what came meanwhile.',
    ].join('\n'),
    response: {
      description: 'The stream of events.',
      contentType: 'text/event-stream',
    },
  })
  @Can.Anyone()
  @Get('stream')
  @Header('Content-Type', 'text/event-stream; charset=utf-8')
  @Header('Cache-Control', 'no-cache, no-transform')
  // nginx would hold the events back in its buffer.
  @Header('X-Accel-Buffering', 'no')
  stream(
    @CurrentUser() user: User,
    @CurrentSession() claims: unknown,
  ): ReadableStream<string> {
    return this.notifications.stream(
      user,
      expirySchema.parse(claims).exp * 1000,
    );
  }

  @ApiRoute({
    summary: 'Notification settings',
    response: {
      description: "The user's settings.",
      schema: notificationSettingsSchema,
    },
  })
  @Can.Anyone()
  @Get('settings')
  settings(@CurrentUser() user: User): Promise<NotificationSettingsView> {
    return this.notifications.settings(user);
  }

  @ApiRoute({
    summary: 'Change notification settings',
    description:
      'A type turned off gets no new notifications, in the list or pushed; those already there stay. `message` turns off the pushes of new encrypted messages and chat requests: the conversations and the live stream still have them.',
    response: {
      description: 'The settings now.',
      schema: notificationSettingsSchema,
    },
  })
  @Can.Anyone()
  @Patch('settings')
  updateSettings(
    @Body({ schema: updateNotificationSettingsSchema })
    input: UpdateNotificationSettingsInput,
    @CurrentUser() user: User,
  ): Promise<NotificationSettingsView> {
    return this.notifications.updateSettings(user, input);
  }

  @ApiRoute({
    summary: 'Mark all notifications as read',
    description:
      'Up to the newest one the user saw, so one that arrived meanwhile stays unread.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Done.' },
  })
  @Can.Anyone()
  @Post('read-all')
  readAll(
    @Body({ schema: readAllSchema }) input: ReadAllInput,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.notifications.readAll(user, input.upTo);
  }

  @ApiRoute({
    summary: 'Mark a notification as read',
    description:
      'With the rest of its group (likes of one post, ...) up to it: what came after stays unread.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Done.' },
    errors: NOT_FOUND,
  })
  @Can.Anyone()
  @Post(':id/read')
  read(
    @Param('id', { schema: notificationIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.notifications.read(user, id);
  }

  @ApiRoute({
    summary: 'Dismiss a notification',
    description:
      'Removes it from the list, with the rest of its group up to it.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Done.' },
    errors: NOT_FOUND,
  })
  @Can.Anyone()
  @Delete(':id')
  dismiss(
    @Param('id', { schema: notificationIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.notifications.dismiss(user, id);
  }
}
