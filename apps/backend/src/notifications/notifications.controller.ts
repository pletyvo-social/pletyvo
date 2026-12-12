import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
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
      'A type turned off gets no new notifications, in the list or pushed; those already there stay.',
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
