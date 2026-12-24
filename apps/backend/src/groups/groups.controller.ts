import { SERVER_BLOCKED } from '../federation/remote-actors.js';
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
import { Throttle } from '@nestjs/throttler';
import { ApiRoute } from '../openapi/api-route.js';
import {
  GROUP_CREATE_THROTTLE,
  MEMBERS_A_MINUTE,
  ThrottleAddress,
} from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import type { z } from 'zod';
import { packsSchema } from '../stickers/sticker.views.js';
import { RemoteGroupStickers } from './remote-group-stickers.service.js';
import { GroupMembersService } from './group-members.service.js';
import {
  type CreateGroupInput,
  createGroupSchema,
  groupParamSchema,
  type GroupSearch,
  groupSearchSchema,
  type InviteInput,
  inviteSchema,
  memberParamSchema,
  type MembersQuery,
  membersQuerySchema,
  type LeaveQuery,
  leaveQuerySchema,
  type RemoveMemberQuery,
  removeMemberQuerySchema,
  type MyGroupsQuery,
  myGroupsQuerySchema,
  type TopicsQuery,
  topicsQuerySchema,
  type UpdateGroupInput,
  updateGroupSchema,
  type UpdateMemberInput,
  updateMemberSchema,
} from './group.schemas.js';
import {
  type GroupPage,
  groupPageSchema,
  type GroupView,
  groupViewSchema,
  type MemberPage,
  memberPageSchema,
  type MembershipView,
  membershipSchema,
  type MemberView,
  memberViewSchema,
  type TopicList,
  topicListSchema,
} from './group.views.js';
import { RemoteGroupModeration } from './remote-group-moderation.service.js';
import { RemoteGroupsService } from './remote-groups.service.js';
import { groupNotFound, GroupsService } from './groups.service.js';

const GROUP_NOT_FOUND = {
  GROUP_NOT_FOUND:
    'No group by that name here; or `@slug@server` names no group of another Pletyvo server that takes group members (asked there for people signed in here alone).',
};
/** What a group of another Pletyvo server may answer besides: its server's silence. */
const ELSEWHERE = {
  [HttpStatus.BAD_GATEWAY]: {
    REMOTE_SERVER_UNREACHABLE:
      "The server of the group (another Pletyvo server) didn't answer in time. What was asked may or may not have been done there: read the group again before relying on it.",
    SERVER_UNREACHABLE:
      "The server of the group (another Pletyvo server) didn't answer, and the group isn't known here.",
  },
};
const MEMBER_NOT_FOUND = {
  MEMBER_NOT_FOUND:
    'No local person by that name, or they have no member, request, invitation or ban in the group.',
};
const STATUS_CONFLICT = {
  MEMBER_STATUS_CONFLICT:
    'The change needs another status: only a request is approved, and only an active member gets a role.',
};

/** Groups: `:slug` is a group's slug or handle. */
@Controller('groups')
export class GroupsController {
  constructor(
    private readonly groups: GroupsService,
    private readonly remote: RemoteGroupsService,
    private readonly moderation: RemoteGroupModeration,
  ) {}

  @ApiRoute({
    summary: 'Create a group',
    description:
      'The user becomes its owner. The slug shares one namespace with usernames and never changes.',
    response: {
      status: HttpStatus.CREATED,
      description: 'The new group.',
      schema: groupViewSchema,
    },
    errors: {
      [HttpStatus.CONFLICT]: {
        NAME_TAKEN: 'A person or group already has this name.',
      },
    },
  })
  @Throttle(GROUP_CREATE_THROTTLE)
  @Can.Anyone()
  @Post()
  create(
    @Body({ schema: createGroupSchema }) input: CreateGroupInput,
    @CurrentUser() user: User,
  ): Promise<GroupView> {
    return this.groups.create(user, input);
  }

  @ApiRoute({
    summary: 'Find groups',
    description:
      'By part of the name or slug and by topic, newest first. With neither, every group.',
    access: 'optional',
    response: { description: 'A page of groups.', schema: groupPageSchema },
  })
  @Can.Anyone()
  @Get()
  search(
    @Query({ schema: groupSearchSchema }) query: GroupSearch,
    @CurrentUser() viewer: User | undefined,
  ): Promise<GroupPage> {
    return this.groups.search(query, viewer ?? null);
  }

  // Before :slug, which would take `mine` as a slug (it's a reserved name).
  @ApiRoute({
    summary: "The signed-in user's groups",
    description:
      'Their groups, requests to join or invitations (`status`), the latest first.',
    response: { description: 'A page of groups.', schema: groupPageSchema },
  })
  @Can.Anyone()
  @Get('mine')
  mine(
    @Query({ schema: myGroupsQuerySchema }) query: MyGroupsQuery,
    @CurrentUser() user: User,
  ): Promise<GroupPage> {
    return this.groups.mine(user, query);
  }

  @ApiRoute({
    summary: 'A group',
    description:
      "Open to anyone. `membership` and `permissions` are the viewer's. Its posts are on its wall: `/walls/{slug}/posts`.",
    access: 'optional',
    response: { description: 'The group.', schema: groupViewSchema },
    errors: {
      [HttpStatus.FORBIDDEN]: SERVER_BLOCKED,
      [HttpStatus.NOT_FOUND]: GROUP_NOT_FOUND,
      ...ELSEWHERE,
    },
  })
  @Can.Anyone()
  @ThrottleAddress({ param: 'slug' })
  @Get(':slug')
  view(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @CurrentUser() viewer: User | undefined,
  ): Promise<GroupView> {
    // `@slug@server` of another Pletyvo server: asked there, in the viewer's name.
    if (this.remote.address(slug)) {
      if (!viewer) throw groupNotFound();
      return this.remote.view(viewer, slug);
    }
    return this.groups.view(slug, viewer ?? null);
  }

  @ApiRoute({
    summary: 'Change a group',
    description:
      'Admins and owners. Only the fields sent change; the slug never does.',
    response: { description: 'The group now.', schema: groupViewSchema },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        INVALID_MEDIA:
          '`avatarMediaId` or `coverMediaId` is not a picture of that kind the user uploaded.',
      },
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN: "The user isn't an admin or owner of the group.",
      },
      [HttpStatus.NOT_FOUND]: GROUP_NOT_FOUND,
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        PICTURES_UNAVAILABLE:
          'A group of another server, which could not fetch the new picture: nothing changed.',
      },
      ...ELSEWHERE,
    },
  })
  @Can.Anyone()
  @ThrottleAddress({ param: 'slug' })
  @Patch(':slug')
  update(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Body({ schema: updateGroupSchema }) input: UpdateGroupInput,
    @CurrentUser() user: User,
  ): Promise<GroupView> {
    if (this.remote.address(slug))
      return this.moderation.update(user, slug, input);
    return this.groups.update(user, slug, input);
  }
}

/** Joining, leaving, and the members of a group. */
@Controller('groups')
export class GroupMembersController {
  constructor(
    private readonly members: GroupMembersService,
    private readonly remote: RemoteGroupsService,
    private readonly remoteStickers: RemoteGroupStickers,
    private readonly moderation: RemoteGroupModeration,
  ) {}

  @ApiRoute({
    summary: 'Join a group',
    description:
      'Open groups: a member at once. By request: a request a moderator approves. By invitation: accepts the invitation. Joining again changes nothing.',
    response: {
      description: "The user's membership now (`active` or `pending`).",
      schema: membershipSchema,
    },
    errors: {
      [HttpStatus.FORBIDDEN]: {
        BANNED_FROM_GROUP: 'The user is banned from the group.',
        INVITE_ONLY:
          "The group is by invitation only, and the user isn't invited.",
        ...SERVER_BLOCKED,
      },
      [HttpStatus.NOT_FOUND]: GROUP_NOT_FOUND,
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        REMOTE_GROUPS_UNSUPPORTED:
          "A group of another Pletyvo server whose server doesn't take members from this one.",
      },
      ...ELSEWHERE,
    },
  })
  @Can.Anyone()
  @ThrottleAddress({ param: 'slug' })
  @Post(':slug/join')
  join(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @CurrentUser() user: User,
  ): Promise<MembershipView> {
    if (this.remote.address(slug)) return this.remote.join(user, slug);
    return this.members.join(user, slug);
  }

  @ApiRoute({
    summary: 'Leave a group',
    description:
      'Also takes back a request or turns down an invitation. The last owner must make someone else owner first.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Left.' },
    errors: {
      [HttpStatus.FORBIDDEN]: SERVER_BLOCKED,
      [HttpStatus.NOT_FOUND]: {
        ...GROUP_NOT_FOUND,
        NOT_A_MEMBER:
          'The user has no membership, request or invitation in the group (a ban stays).',
      },
      [HttpStatus.CONFLICT]: {
        LAST_OWNER: 'The user is the only owner.',
        MEMBERSHIP_CHANGED:
          'The membership is no longer the one in `expect` (a request approved meanwhile).',
      },
      ...ELSEWHERE,
    },
  })
  @Can.Anyone()
  @ThrottleAddress({ param: 'slug' })
  @Post(':slug/leave')
  leave(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Query({ schema: leaveQuerySchema }) query: LeaveQuery,
    @CurrentUser() user: User,
  ): Promise<void> {
    if (this.remote.address(slug))
      return this.remote.leave(user, slug, query.expect);
    return this.members.leave(user, slug, query.expect);
  }

  @ApiRoute({
    summary: 'The sticker packs of a group on another server',
    description:
      'For its members here, to send in it: read from its server, the pictures copied here (one that has not come yet is left out). A group here has `GET /groups/{slug}/sticker-packs`.',
    response: { description: 'The packs.', schema: packsSchema },
    errors: {
      [HttpStatus.FORBIDDEN]: {
        NOT_A_MEMBER: "The user isn't an active member of the group.",
        ...SERVER_BLOCKED,
      },
      [HttpStatus.NOT_FOUND]: {
        GROUP_NOT_FOUND: 'No such group on another server.',
      },
      ...ELSEWHERE,
    },
  })
  @Can.Anyone()
  @ThrottleAddress({ param: 'slug' })
  @Get(':slug/stickers')
  stickers(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @CurrentUser() user: User,
  ): Promise<z.infer<typeof packsSchema>> {
    return this.remoteStickers.packs(user, slug);
  }

  @ApiRoute({
    summary: "A group's members",
    description:
      'In the order they came. Active members for anyone signed in; requests, invitations and bans for moderators and up.',
    response: { description: 'A page of members.', schema: memberPageSchema },
    errors: {
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN:
          "Another status than active, and the user isn't a moderator.",
        MEMBERS_HIDDEN:
          "The group hides its members, and the user isn't a moderator.",
        ...SERVER_BLOCKED,
      },
      [HttpStatus.NOT_FOUND]: GROUP_NOT_FOUND,
      ...ELSEWHERE,
    },
  })
  @Can.Anyone()
  @ThrottleAddress({ param: 'slug' }, MEMBERS_A_MINUTE)
  @Get(':slug/members')
  list(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Query({ schema: membersQuerySchema }) query: MembersQuery,
    @CurrentUser() user: User,
  ): Promise<MemberPage> {
    if (this.remote.address(slug)) {
      return this.moderation.members(user, slug, query);
    }
    return this.members.list(slug, user, query);
  }

  @ApiRoute({
    summary: 'Invite someone to a group',
    description:
      'Moderators and up. Someone here (a username or handle), or of another Pletyvo server that takes group members (`@name@server`, looked up there), whose server is told. The person joins by accepting (`POST /api/v1/groups/{slug}/join`, or through their own server), or turns it down by leaving.',
    response: {
      status: HttpStatus.CREATED,
      description: 'The invitation.',
      schema: memberViewSchema,
    },
    errors: {
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN: "The user isn't a moderator of the group.",
        ...SERVER_BLOCKED,
      },
      [HttpStatus.NOT_FOUND]: {
        ...GROUP_NOT_FOUND,
        PROFILE_NOT_FOUND:
          'Nobody by that name, here or on that server, or the handle is no address.',
      },
      [HttpStatus.CONFLICT]: {
        MEMBERSHIP_EXISTS:
          'The person is already a member, has asked to join, is invited or is banned.',
      },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        REMOTE_GROUPS_UNSUPPORTED:
          "The person's server can't have members of groups here: an older Pletyvo, or other software.",
      },
      [HttpStatus.BAD_GATEWAY]: {
        ...ELSEWHERE[HttpStatus.BAD_GATEWAY],
        SERVER_UNREACHABLE:
          "The person's server didn't answer, and nobody of that name is known here. A 422 when the group is on another server.",
      },
    },
  })
  @Can.Anyone()
  @ThrottleAddress({ param: 'slug', body: 'handle' })
  @Post(':slug/invitations')
  invite(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Body({ schema: inviteSchema }) input: InviteInput,
    @CurrentUser() user: User,
  ): Promise<MemberView> {
    if (this.remote.address(slug))
      return this.moderation.invite(user, slug, input);
    return this.members.invite(user, slug, input);
  }

  @ApiRoute({
    summary: 'Approve, ban, or change the role of a member',
    description:
      '`status: active` approves a request (moderators and up); `banned` bans (moderators and up, of lower rank). `role`: admins give roles below their own to members below them, owners give any, and anyone may step down. Owners are changed by nobody else.',
    response: { description: 'The member now.', schema: memberViewSchema },
    errors: {
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN: "The user's role doesn't allow this change.",
        MEMBERS_HIDDEN:
          "The group hides its members, the member isn't the user, and the user isn't a moderator.",
      },
      [HttpStatus.NOT_FOUND]: { ...GROUP_NOT_FOUND, ...MEMBER_NOT_FOUND },
      [HttpStatus.CONFLICT]: {
        ...STATUS_CONFLICT,
        LAST_OWNER: 'It would leave the group without an owner.',
      },
      ...ELSEWHERE,
    },
  })
  @Can.Anyone()
  @ThrottleAddress({ param: 'slug' }, MEMBERS_A_MINUTE)
  @Patch(':slug/members/:member')
  update(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Param('member', { schema: memberParamSchema }) member: string,
    @Body({ schema: updateMemberSchema }) input: UpdateMemberInput,
    @CurrentUser() user: User,
  ): Promise<MemberView> {
    if (this.remote.address(slug))
      return this.moderation.updateMember(user, slug, member, input);
    return this.members.update(user, slug, member, input);
  }

  @ApiRoute({
    summary: 'Remove someone from a group',
    description:
      'Kicks a member (they may join again), refuses a request, takes back an invitation, or lifts a ban. Moderators and up, of higher rank than the person.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Removed.' },
    errors: {
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN: "The user's role doesn't allow it.",
        MEMBERS_HIDDEN:
          "The group hides its members, and the user isn't a moderator.",
      },
      [HttpStatus.NOT_FOUND]: { ...GROUP_NOT_FOUND, ...MEMBER_NOT_FOUND },
      [HttpStatus.CONFLICT]: {
        MEMBERSHIP_CHANGED:
          'The row is no longer in the status in `expect` (banned meanwhile, or the ban lifted and the person back).',
      },
      ...ELSEWHERE,
    },
  })
  @Can.Anyone()
  @ThrottleAddress({ param: 'slug' }, MEMBERS_A_MINUTE)
  @Delete(':slug/members/:member')
  remove(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Param('member', { schema: memberParamSchema }) member: string,
    @Query({ schema: removeMemberQuerySchema }) query: RemoveMemberQuery,
    @CurrentUser() user: User,
  ): Promise<void> {
    if (this.remote.address(slug))
      return this.moderation.removeMember(user, slug, member, query.expect);
    return this.members.remove(user, slug, member, query.expect);
  }
}

/**
 * The topics groups use. Not under `/groups`, where any name may be a group's
 * slug: one called `topics` was possible before the list existed.
 */
@Controller('group-topics')
export class GroupTopicsController {
  constructor(private readonly groups: GroupsService) {}

  @ApiRoute({
    summary: 'Topics in use',
    description:
      'The topics local groups use most, each with how many groups have it, as counted up to a minute ago: for browsing groups by topic.',
    access: 'optional',
    response: { description: 'The topics.', schema: topicListSchema },
  })
  @Can.Anyone()
  @Get()
  list(
    @Query({ schema: topicsQuerySchema }) query: TopicsQuery,
  ): Promise<TopicList> {
    return this.groups.topics(query);
  }
}
