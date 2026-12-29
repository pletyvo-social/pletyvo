import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import { ApiRoute } from '../openapi/api-route.js';
import {
  CONVERSATION_OPEN_THROTTLE,
  GROUP_INVITE_THROTTLE,
} from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import {
  chatIdParamSchema,
  type CreateGroupChatInput,
  createGroupChatSchema,
  type DepartFromGroupInput,
  departFromGroupSchema,
  type GroupNotificationsInput,
  groupNotificationsSchema,
  type InviteToGroupInput,
  inviteToGroupSchema,
  type RenewInvitesInput,
  renewInvitesSchema,
} from './group-chat.schemas.js';
import {
  type GroupChatDetails,
  groupChatDetailsSchema,
  type GroupChatList,
  groupChatListSchema,
  type GroupChatView,
  groupChatViewSchema,
} from './group-chat.views.js';
import { GroupChatsElsewhere } from './group-chats-elsewhere.service.js';
import { GroupChatsService } from './group-chats.service.js';

export const NOT_IN_GROUP = {
  GROUP_CHAT_UNAVAILABLE:
    'No such group chat, or the user is not in it (any more).',
};
export const GROUP_STALE = {
  GROUP_CHAT_STALE:
    'The members, their keys or the name changed since the device read them: read the chat again, and repeat with what is there now.',
};
/** 502 of a route that is asked of the chat's server, when that is another one. */
export const CHAT_SERVER_SILENT = {
  REMOTE_SERVER_UNREACHABLE:
    'The chat is on another server, which didn’t answer.',
};
export const GROUP_KEY_INVALID = {
  CHAT_KEY_INVALID:
    'The chat key names another group, or another creator than the user.',
};
const OWNER_ONLY = { FORBIDDEN: 'Only the owner of the group does this.' };

/**
 * Encrypted group chats, and who is in them. What concerns a chat of
 * another Pletyvo server is asked of that one (GroupChatsElsewhere).
 */
@Controller('group-chats')
export class GroupChatsController {
  constructor(
    private readonly chats: GroupChatsService,
    private readonly elsewhere: GroupChatsElsewhere,
  ) {}

  @ApiRoute({
    summary: 'The user’s group chats and invitations',
    response: {
      description: 'All of them, the latest active first.',
      schema: groupChatListSchema,
    },
  })
  @Can.Anyone()
  @Get()
  async list(@CurrentUser() user: User): Promise<GroupChatList> {
    const [{ items }, others] = await Promise.all([
      this.chats.list(user),
      this.elsewhere.list(user),
    ]);
    return {
      items: [...items, ...others].sort(
        (a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime(),
      ),
    };
  }

  @ApiRoute({
    summary: 'Make a group chat',
    description:
      'With its first chat key, for the owner alone, and its name and picture encrypted under it.',
    response: { description: 'The chat.', schema: groupChatViewSchema },
    errors: {
      [HttpStatus.CONFLICT]: {
        E2EE_SETUP_REQUIRED: 'The user has not turned messages on.',
        ...GROUP_STALE,
      },
      [HttpStatus.UNPROCESSABLE_ENTITY]: GROUP_KEY_INVALID,
    },
  })
  @Can.Anyone()
  @Throttle(CONVERSATION_OPEN_THROTTLE)
  @Post()
  create(
    @CurrentUser() user: User,
    @Body({ schema: createGroupChatSchema }) input: CreateGroupChatInput,
  ): Promise<GroupChatView> {
    return this.chats.create(user, input);
  }

  @ApiRoute({
    summary: 'A group chat and who is in it',
    response: {
      description: 'The chat and its people.',
      schema: groupChatDetailsSchema,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: NOT_IN_GROUP,
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Get(':id')
  async details(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
  ): Promise<GroupChatDetails> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.details(user, chat)
      : this.chats.details(user, id);
  }

  @ApiRoute({
    summary: 'Delete a group chat for everyone',
    response: { status: HttpStatus.NO_CONTENT, description: 'Deleted.' },
    errors: {
      [HttpStatus.NOT_FOUND]: NOT_IN_GROUP,
      [HttpStatus.FORBIDDEN]: OWNER_ONLY,
    },
  })
  @Can.Anyone()
  @Delete(':id')
  remove(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
  ): Promise<void> {
    return this.chats.remove(user, id);
  }

  @ApiRoute({
    summary: 'Invite someone',
    description:
      'Anyone with messages on, here or on another Pletyvo server that takes part in group chats, with the owner’s signed word for exactly the keys the person has now, and the name and picture sealed to them. They join by themselves. The owner is not told that someone declined, or never sees it because they blocked the owner.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Invited.' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        GROUP_CHAT_UNAVAILABLE:
          'No such group chat, or nobody of that name or address.',
        E2EE_NOT_AVAILABLE: 'The person has not turned messages on.',
      },
      [HttpStatus.FORBIDDEN]: {
        ...OWNER_ONLY,
        MESSAGES_BLOCKED_BY_YOU: 'The owner blocked this person.',
        MESSAGES_PROFILE_NOT_FEDERATED:
          'The person is on another server, isn’t a friend, and the owner’s profile is hidden from other servers.',
      },
      [HttpStatus.CONFLICT]: {
        ...GROUP_STALE,
        GROUP_CHAT_FULL: 'The group has 100 people, invited ones included.',
        GROUP_CHAT_MEMBER_EXISTS: 'The person is in it or invited already.',
        GROUP_CHAT_SERVER_UNSUPPORTED:
          'The person’s server doesn’t take part in group chats.',
      },
      [HttpStatus.BAD_GATEWAY]: {
        SERVER_UNREACHABLE: 'The person’s server didn’t answer.',
      },
    },
  })
  @Can.Anyone()
  @Throttle(GROUP_INVITE_THROTTLE)
  @Post(':id/invitations')
  invite(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: inviteToGroupSchema }) input: InviteToGroupInput,
  ): Promise<void> {
    return this.chats.invite(user, id, input);
  }

  @ApiRoute({
    summary: 'Sign the invitations of people in the group again',
    description:
      'After the owner started over with new keys: whoever joins later has never seen the old ones, and could check nobody’s invitation.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Stored.' },
    errors: {
      [HttpStatus.NOT_FOUND]: NOT_IN_GROUP,
      [HttpStatus.FORBIDDEN]: OWNER_ONLY,
      [HttpStatus.CONFLICT]: GROUP_STALE,
    },
  })
  @Can.Anyone()
  @Put(':id/invitations')
  renewInvites(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: renewInvitesSchema }) input: RenewInvitesInput,
  ): Promise<void> {
    return this.chats.renewInvites(user, id, input);
  }

  @ApiRoute({
    summary: 'Join a group chat the user is invited to',
    description:
      'The user sees what is written from now on. Joining again changes nothing.',
    response: { description: 'The chat.', schema: groupChatViewSchema },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        GROUP_CHAT_UNAVAILABLE:
          'No invitation, or one of the two blocked the other.',
      },
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Post(':id/join')
  async join(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
  ): Promise<GroupChatView> {
    const chat = await this.elsewhere.find(user, id);
    return chat ? this.elsewhere.join(user, chat) : this.chats.join(user, id);
  }

  @ApiRoute({
    summary: 'Leave, remove a member, decline or take back an invitation',
    description:
      'At once, also from a chat of another server that is silent: it is told later. A member leaves by their own signed word; the owner removes one by theirs. The next message goes under a new chat key.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Gone.' },
    errors: {
      [HttpStatus.NOT_FOUND]: NOT_IN_GROUP,
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN:
          'Someone else’s to do: the owner removes others, and deletes the chat rather than leaves it.',
      },
      [HttpStatus.CONFLICT]: {
        GROUP_CHAT_STALE:
          'The proof is missing or for other keys: the person joined or changed their keys since.',
      },
    },
  })
  @Can.Anyone()
  @Post(':id/departures')
  async depart(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: departFromGroupSchema }) input: DepartFromGroupInput,
  ): Promise<void> {
    const memberId = input.memberId ?? user.actorId;
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.depart(user, chat, { ...input, memberId })
      : this.chats.depart(user, id, { ...input, memberId });
  }

  @ApiRoute({
    summary: 'Mute or unmute a group chat, for the user alone',
    response: { status: HttpStatus.NO_CONTENT, description: 'Saved.' },
    errors: {
      [HttpStatus.NOT_FOUND]: NOT_IN_GROUP,
      [HttpStatus.BAD_GATEWAY]: CHAT_SERVER_SILENT,
    },
  })
  @Can.Anyone()
  @Put(':id/notifications')
  async notifications(
    @CurrentUser() user: User,
    @Param('id', { schema: chatIdParamSchema }) id: string,
    @Body({ schema: groupNotificationsSchema }) input: GroupNotificationsInput,
  ): Promise<void> {
    const chat = await this.elsewhere.find(user, id);
    return chat
      ? this.elsewhere.notifications(user, chat, input)
      : this.chats.notifications(user, id, input);
  }
}
