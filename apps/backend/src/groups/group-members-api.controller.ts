import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { Actor } from '../actors/actor.entity.js';
import { AppException } from '../common/app.exception.js';
import { SignedRequests } from '../federation/signed-requests.js';
import { ApiRoute } from '../openapi/api-route.js';
import {
  type DeletePersonaQuery,
  deletePersonaQuerySchema,
  personaParamSchema,
} from '../personas/persona.schemas.js';
import { type PageQuery, pageQuerySchema } from '../posts/post.schemas.js';
import { GROUP_MEMBERS_API_THROTTLE } from '../rate-limit/rate-limit.module.js';
import {
  type PostStatesInput,
  postStatesSchema,
  type PostUriQuery,
  postUriQuerySchema,
  type RemoteCommentInput,
  remoteCommentInputSchema,
  type RemoteEditInput,
  type RemoteGroupEdit,
  remoteGroupEditSchema,
  remoteEditInputSchema,
  type RemotePersonaEdit,
  remotePersonaEditSchema,
  type RemotePersonaInput,
  remotePersonaInputSchema,
  type RemotePostInput,
  remotePostInputSchema,
  type RemoteReactionInput,
  remoteReactionInputSchema,
} from './group-members-api.schemas.js';
import { GroupMembersApiService } from './group-members-api.service.js';
import {
  type RemoteComment,
  type RemoteCommentPage,
  remoteCommentPageSchema,
  remoteCommentSchema,
  type RemoteGroupCard,
  remoteGroupCardSchema,
  type RemoteGroupPost,
  type RemoteGroupPostPage,
  remoteGroupPostPageSchema,
  remoteGroupPostSchema,
  type RemoteIdentities,
  remoteIdentitiesSchema,
  type RemoteLikes,
  remoteLikesSchema,
  type RemoteMember,
  type RemoteMemberPage,
  remoteMemberPageSchema,
  remoteMemberSchema,
  type RemoteMembership,
  remoteMembershipSchema,
  type RemotePersona,
  remotePersonaSchema,
  type RemotePostStates,
  remotePostStatesSchema,
  type RemoteReactionsAnswer,
  remoteReactionsAnswerSchema,
  type RemoteReactorPage,
  remoteReactorPageSchema,
  type RemoteStickerPacks,
  remoteStickerPacksSchema,
} from './group-members-api.views.js';
import { SERVER_BLOCKED } from '../federation/remote-actors.js';
import {
  groupParamSchema,
  type InviteInput,
  inviteSchema,
  type LeaveQuery,
  leaveQuerySchema,
  memberParamSchema,
  type MembersQuery,
  membersQuerySchema,
  removeMemberQuerySchema,
  type RemoveMemberQuery,
  type UpdateMemberInput,
  updateMemberSchema,
} from './group.schemas.js';

const BETWEEN_SERVERS =
  'For other Pletyvo servers, not for the web app (docs/urls.md): the request carries an HTTP Signature by the key of the person who asks, as their server signs it; a POST, PUT or DELETE covers its body with its digest. The person is treated as someone without an account here, by the same rules.';

const SIGNED = {
  [HttpStatus.UNAUTHORIZED]: {
    SIGNATURE_REQUIRED:
      'The request has no valid HTTP Signature by a person of another server, with an address.',
  },
};
const GROUP_NOT_FOUND = {
  [HttpStatus.NOT_FOUND]: { GROUP_NOT_FOUND: 'No such group here.' },
};
const POST_NOT_FOUND = {
  [HttpStatus.NOT_FOUND]: {
    POST_NOT_FOUND:
      "No such post or comment on a group's wall here, or the person may not read it.",
  },
};
const NOT_A_MEMBER = {
  NOT_A_MEMBER: "The person isn't an active member of the group.",
};
const CANNOT_POST_AS = {
  CANNOT_POST_AS:
    '`as` is neither a persona of theirs in the group nor the group they may write as.',
};
const PICTURES_UNAVAILABLE = {
  [HttpStatus.UNPROCESSABLE_ENTITY]: {
    PICTURES_UNAVAILABLE:
      'A picture could not be fetched, or is no picture: nothing was posted.',
  },
};
const PERSONA_NOT_FOUND = {
  PERSONA_NOT_FOUND:
    "No such persona here, or (to change it) it isn't the person's, it was deleted, or they're no longer in its group.",
};
const FORBIDDEN_STICKER = { FORBIDDEN: 'A sticker the person may not send.' };
const FORBIDDEN = {
  [HttpStatus.FORBIDDEN]: { FORBIDDEN: 'The person may not change it.' },
};
const MEMBER_FORBIDDEN = {
  FORBIDDEN: "The person's role doesn't allow it.",
  MEMBERS_HIDDEN: 'The group shows its members to its moderators alone.',
};
const MEMBER_NOT_FOUND = {
  GROUP_NOT_FOUND: 'No such group here.',
  MEMBER_NOT_FOUND: "Nobody of that address is in the group's lists.",
};
/** What is only read: a person's wall here too (PeopleApiController). */
const SHARED_POST_NOT_FOUND = {
  [HttpStatus.NOT_FOUND]: {
    POST_NOT_FOUND:
      "No such post on a group's or a person's wall here, or the person may not read it.",
  },
};

/**
 * The API between Pletyvo servers for members of groups here who live on
 * another server (docs/urls.md, docs/guide/federation.md): their server
 * relays what they ask, signed with their key, and this server answers as
 * the group's authority. Its counts and comments of posts serve people's
 * walls here too (PeopleApiController), read only. Outside the client
 * API; nothing in it may be kept by a shared cache.
 */
@Throttle(GROUP_MEMBERS_API_THROTTLE)
@Controller({ path: 'group-members-api', version: VERSION_NEUTRAL })
export class GroupMembersApiController {
  constructor(
    private readonly signed: SignedRequests,
    private readonly api: GroupMembersApiService,
  ) {}

  @ApiRoute({
    summary: 'A group, for another server',
    description: `${BETWEEN_SERVERS} The group as the person may see it, with their membership.`,
    access: 'public',
    response: { description: 'The group.', schema: remoteGroupCardSchema },
    errors: { ...SIGNED, ...GROUP_NOT_FOUND },
  })
  @Get('groups/:slug')
  async card(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteGroupCard> {
    return this.api.card(await this.signer(req, res), slug);
  }

  @ApiRoute({
    summary: "A group's posts, for another server",
    description: `${BETWEEN_SERVERS} The posts on the group's wall the person may read: its members' posts for members too once they are one.`,
    access: 'public',
    response: { description: 'A page.', schema: remoteGroupPostPageSchema },
    errors: { ...SIGNED, ...GROUP_NOT_FOUND },
  })
  @Get('groups/:slug/posts')
  async posts(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteGroupPostPage> {
    return this.api.wall(await this.signer(req, res), slug, page);
  }

  @ApiRoute({
    summary: 'Post in a group, for another server',
    description: `${BETWEEN_SERVERS} By the group's post policy, as for a member here.`,
    access: 'public',
    response: {
      status: HttpStatus.CREATED,
      description: 'The post.',
      schema: remoteGroupPostSchema,
    },
    errors: {
      ...SIGNED,
      ...GROUP_NOT_FOUND,
      [HttpStatus.BAD_REQUEST]: {
        NOT_PINNABLE: 'Only what the group writes is pinned.',
      },
      [HttpStatus.FORBIDDEN]: {
        ...NOT_A_MEMBER,
        ...CANNOT_POST_AS,
        WALL_CLOSED: 'Only the group’s admins post there.',
        NOT_PINNABLE: 'Only its moderators and up pin.',
        ...FORBIDDEN_STICKER,
      },
      ...PICTURES_UNAVAILABLE,
    },
  })
  @Post('groups/:slug/posts')
  async createPost(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Body({ schema: remotePostInputSchema }) input: RemotePostInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteGroupPost> {
    return this.api.createPost(await this.signer(req, res), slug, input);
  }

  @ApiRoute({
    summary: "A group's sticker packs, for another server",
    description: `${BETWEEN_SERVERS} Those its members may send there.`,
    access: 'public',
    response: { description: 'The packs.', schema: remoteStickerPacksSchema },
    errors: {
      ...SIGNED,
      ...GROUP_NOT_FOUND,
      [HttpStatus.FORBIDDEN]: NOT_A_MEMBER,
    },
  })
  @Get('groups/:slug/stickers')
  async stickers(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteStickerPacks> {
    return this.api.stickerPacks(await this.signer(req, res), slug);
  }

  @ApiRoute({
    summary: 'Whom to write as in a group, for another server',
    description: `${BETWEEN_SERVERS} Their personas there, and whether they may write as the group.`,
    access: 'public',
    response: { description: 'Whom.', schema: remoteIdentitiesSchema },
    errors: {
      ...SIGNED,
      ...GROUP_NOT_FOUND,
      [HttpStatus.FORBIDDEN]: NOT_A_MEMBER,
    },
  })
  @Get('groups/:slug/identities')
  async identities(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteIdentities> {
    return this.api.identities(await this.signer(req, res), slug);
  }

  @ApiRoute({
    summary: 'Make a persona in a group, for another server',
    description: `${BETWEEN_SERVERS} Active members, while the group allows personas, up to 3 each. \`avatar\` is a picture on the asking server, copied here.`,
    access: 'public',
    response: {
      status: HttpStatus.CREATED,
      description: 'The new persona.',
      schema: remotePersonaSchema,
    },
    errors: {
      ...SIGNED,
      ...GROUP_NOT_FOUND,
      [HttpStatus.FORBIDDEN]: {
        ...NOT_A_MEMBER,
        PERSONAS_OFF: "The group's admins turned personas off.",
      },
      [HttpStatus.CONFLICT]: {
        PERSONA_LIMIT: 'The person has 3 live personas in the group already.',
      },
      ...PICTURES_UNAVAILABLE,
    },
  })
  @Post('groups/:slug/personas')
  async createPersona(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Body({ schema: remotePersonaInputSchema }) input: RemotePersonaInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemotePersona> {
    return this.api.createPersona(await this.signer(req, res), slug, input);
  }

  @ApiRoute({
    summary: 'A persona, for another server',
    description: `${BETWEEN_SERVERS} Who plays it only for who may know.`,
    access: 'public',
    response: { description: 'The persona.', schema: remotePersonaSchema },
    errors: { ...SIGNED, [HttpStatus.NOT_FOUND]: PERSONA_NOT_FOUND },
  })
  @Get('personas/:name')
  async persona(
    @Param('name', { schema: personaParamSchema }) name: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemotePersona> {
    return this.api.persona(await this.signer(req, res), name);
  }

  @ApiRoute({
    summary: 'Change a persona, for another server',
    description: `${BETWEEN_SERVERS} Its owner, while a member of its group. Only the fields sent change.`,
    access: 'public',
    response: { description: 'The persona now.', schema: remotePersonaSchema },
    errors: {
      ...SIGNED,
      [HttpStatus.NOT_FOUND]: PERSONA_NOT_FOUND,
      ...PICTURES_UNAVAILABLE,
    },
  })
  @Patch('personas/:name')
  async updatePersona(
    @Param('name', { schema: personaParamSchema }) name: string,
    @Body({ schema: remotePersonaEditSchema }) input: RemotePersonaEdit,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemotePersona> {
    return this.api.updatePersona(await this.signer(req, res), name, input);
  }

  @ApiRoute({
    summary: 'Delete a persona, for another server',
    description: `${BETWEEN_SERVERS} For good, by its owner while a member of its group.`,
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Deleted.' },
    errors: { ...SIGNED, [HttpStatus.NOT_FOUND]: PERSONA_NOT_FOUND },
  })
  @Delete('personas/:name')
  async removePersona(
    @Param('name', { schema: personaParamSchema }) name: string,
    @Query({ schema: deletePersonaQuerySchema }) query: DeletePersonaQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    return this.api.removePersona(await this.signer(req, res), name, query);
  }

  @ApiRoute({
    summary: 'Edit a post or comment, for another server',
    description: `${BETWEEN_SERVERS} The words of one on a group's wall that the person wrote.`,
    access: 'public',
    response: {
      description: 'As it is now; a comment too, in the shape of a post.',
      schema: remoteGroupPostSchema,
    },
    errors: {
      ...SIGNED,
      ...POST_NOT_FOUND,
      ...FORBIDDEN,
      [HttpStatus.BAD_REQUEST]: {
        CONTENT_REQUIRED: 'It has no pictures, so it needs words.',
        COMMENT_TOO_LONG: 'Longer than a comment may be.',
      },
    },
  })
  @Patch('posts')
  async edit(
    @Query({ schema: postUriQuerySchema }) query: PostUriQuery,
    @Body({ schema: remoteEditInputSchema }) input: RemoteEditInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteGroupPost> {
    return this.api.edit(await this.signer(req, res), query.uri, input.content);
  }

  @ApiRoute({
    summary: 'Delete a post, for another server',
    description: `${BETWEEN_SERVERS} One the person wrote, or any as a moderator of the group.`,
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Done.' },
    errors: { ...SIGNED, ...POST_NOT_FOUND, ...FORBIDDEN },
  })
  @Delete('posts')
  async deletePost(
    @Query({ schema: postUriQuerySchema }) query: PostUriQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.api.deletePost(await this.signer(req, res), query.uri);
  }

  @ApiRoute({
    summary: 'Pin a post, for another server',
    description: `${BETWEEN_SERVERS} One the group wrote, by its moderators and up, in place of the one pinned before.`,
    access: 'public',
    response: { description: 'The post.', schema: remoteGroupPostSchema },
    errors: {
      ...SIGNED,
      ...POST_NOT_FOUND,
      [HttpStatus.FORBIDDEN]: { NOT_PINNABLE: 'The person may not pin it.' },
    },
  })
  @Put('posts/pin')
  async pin(
    @Query({ schema: postUriQuerySchema }) query: PostUriQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteGroupPost> {
    return this.api.pin(await this.signer(req, res), query.uri, true);
  }

  @ApiRoute({
    summary: 'Unpin a post, for another server',
    description: `${BETWEEN_SERVERS} Nothing to unpin is fine too.`,
    access: 'public',
    response: { description: 'The post.', schema: remoteGroupPostSchema },
    errors: {
      ...SIGNED,
      ...POST_NOT_FOUND,
      [HttpStatus.FORBIDDEN]: { NOT_PINNABLE: 'The person may not pin it.' },
    },
  })
  @Delete('posts/pin')
  async unpin(
    @Query({ schema: postUriQuerySchema }) query: PostUriQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteGroupPost> {
    return this.api.pin(await this.signer(req, res), query.uri, false);
  }

  @ApiRoute({
    summary: 'React to a comment, for another server',
    description: `${BETWEEN_SERVERS} One emoji each, on a comment on a group's wall the person may read; another replaces it.`,
    access: 'public',
    response: {
      description: 'Its reactions now.',
      schema: remoteReactionsAnswerSchema,
    },
    errors: {
      ...SIGNED,
      ...POST_NOT_FOUND,
      [HttpStatus.BAD_REQUEST]: {
        REACTION_ONLY_ON_COMMENTS: 'It is a post, which takes likes alone.',
      },
    },
  })
  @Put('comments/reaction')
  async react(
    @Query({ schema: postUriQuerySchema }) query: PostUriQuery,
    @Body({ schema: remoteReactionInputSchema }) input: RemoteReactionInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteReactionsAnswer> {
    return this.api.react(await this.signer(req, res), query.uri, input.emoji);
  }

  @ApiRoute({
    summary: 'Take back a reaction, for another server',
    description: `${BETWEEN_SERVERS} Nothing to take back is fine too.`,
    access: 'public',
    response: {
      description: 'Its reactions now.',
      schema: remoteReactionsAnswerSchema,
    },
    errors: { ...SIGNED, ...POST_NOT_FOUND },
  })
  @Delete('comments/reaction')
  async unreact(
    @Query({ schema: postUriQuerySchema }) query: PostUriQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteReactionsAnswer> {
    return this.api.react(await this.signer(req, res), query.uri, null);
  }

  @ApiRoute({
    summary: "A group's members, for another server",
    description: `${BETWEEN_SERVERS} Its active members, unless it hides them from the person; its requests, invitations and bans, for its moderators and up.`,
    access: 'public',
    response: { description: 'A page.', schema: remoteMemberPageSchema },
    errors: {
      ...SIGNED,
      ...GROUP_NOT_FOUND,
      [HttpStatus.FORBIDDEN]: {
        MEMBERS_HIDDEN: 'The group shows its members to its moderators alone.',
        FORBIDDEN:
          'Another status than active, and the person is no moderator.',
      },
    },
  })
  @Get('groups/:slug/members')
  async members(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Query({ schema: membersQuerySchema }) query: MembersQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteMemberPage> {
    return this.api.memberList(await this.signer(req, res), slug, query);
  }

  @ApiRoute({
    summary: 'Change a group, for another server',
    description: `${BETWEEN_SERVERS} Its admins and owners. Only the fields sent change; its pictures are copied here first.`,
    access: 'public',
    response: { description: 'The group.', schema: remoteGroupCardSchema },
    errors: {
      ...SIGNED,
      ...GROUP_NOT_FOUND,
      ...FORBIDDEN,
      ...PICTURES_UNAVAILABLE,
    },
  })
  @Patch('groups/:slug')
  async update(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Body({ schema: remoteGroupEditSchema }) input: RemoteGroupEdit,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteGroupCard> {
    return this.api.update(await this.signer(req, res), slug, input);
  }

  @ApiRoute({
    summary: 'Invite someone to a group, for another server',
    description: `${BETWEEN_SERVERS} Its moderators and up; \`handle\` is the whole address, \`@name@server\`.`,
    access: 'public',
    response: {
      status: HttpStatus.CREATED,
      description: 'The invitation.',
      schema: remoteMemberSchema,
    },
    errors: {
      ...SIGNED,
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN: 'The person is no moderator of the group.',
        ...SERVER_BLOCKED,
      },
      [HttpStatus.NOT_FOUND]: {
        GROUP_NOT_FOUND: 'No such group here.',
        PROFILE_NOT_FOUND: 'Nobody has that address.',
      },
      [HttpStatus.CONFLICT]: {
        MEMBERSHIP_EXISTS:
          'They are a member, asked to join, are invited or banned.',
      },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        REMOTE_GROUPS_UNSUPPORTED:
          'Their server takes no part in groups elsewhere.',
        SERVER_UNREACHABLE: "Their server didn't answer.",
      },
    },
  })
  @Post('groups/:slug/invitations')
  async invite(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Body({ schema: inviteSchema }) input: InviteInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteMember> {
    return this.api.invite(await this.signer(req, res), slug, input);
  }

  @ApiRoute({
    summary: 'Approve, ban or give a role, for another server',
    description: `${BETWEEN_SERVERS} As \`PATCH /api/v1/groups/{slug}/members/{member}\`; \`member\` is the whole address, \`@name@server\`.`,
    access: 'public',
    response: { description: 'The member now.', schema: remoteMemberSchema },
    errors: {
      ...SIGNED,
      [HttpStatus.FORBIDDEN]: MEMBER_FORBIDDEN,
      [HttpStatus.NOT_FOUND]: MEMBER_NOT_FOUND,
      [HttpStatus.CONFLICT]: {
        MEMBER_STATUS_CONFLICT:
          'Only a request is approved, and only an active member gets a role.',
        LAST_OWNER: 'It would leave the group without an owner.',
      },
    },
  })
  @Patch('groups/:slug/members/:member')
  async updateMember(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Param('member', { schema: memberParamSchema }) member: string,
    @Body({ schema: updateMemberSchema }) input: UpdateMemberInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteMember> {
    return this.api.updateMember(
      await this.signer(req, res),
      slug,
      member,
      input,
    );
  }

  @ApiRoute({
    summary: 'Remove someone from a group, for another server',
    description: `${BETWEEN_SERVERS} As \`DELETE /api/v1/groups/{slug}/members/{member}\`: removes a member, refuses a request, takes back an invitation or lifts a ban.`,
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Done.' },
    errors: {
      ...SIGNED,
      [HttpStatus.FORBIDDEN]: MEMBER_FORBIDDEN,
      [HttpStatus.NOT_FOUND]: MEMBER_NOT_FOUND,
      [HttpStatus.CONFLICT]: {
        MEMBERSHIP_CHANGED: 'It is no longer in the status in `expect`.',
      },
    },
  })
  @Delete('groups/:slug/members/:member')
  async removeMember(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Param('member', { schema: memberParamSchema }) member: string,
    @Query({ schema: removeMemberQuerySchema }) query: RemoveMemberQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.api.removeMember(
      await this.signer(req, res),
      slug,
      member,
      query.expect,
    );
  }

  @ApiRoute({
    summary: 'Join a group, for another server',
    description: `${BETWEEN_SERVERS} Joins an open group, asks to join one that approves each request, or accepts an invitation.`,
    access: 'public',
    response: {
      status: HttpStatus.OK,
      description: "The person's membership now.",
      schema: remoteMembershipSchema,
    },
    errors: {
      ...SIGNED,
      ...GROUP_NOT_FOUND,
      [HttpStatus.FORBIDDEN]: {
        INVITE_ONLY: 'The group takes only people it invited.',
        BANNED_FROM_GROUP: 'The person is banned from the group.',
      },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        REMOTE_GROUPS_UNSUPPORTED:
          "The person's server doesn't say it takes group members (NodeInfo).",
      },
    },
  })
  @Post('groups/:slug/join')
  async join(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteMembership> {
    return this.api.join(await this.signer(req, res), slug);
  }

  @ApiRoute({
    summary: 'Leave a group, for another server',
    description: `${BETWEEN_SERVERS} Leaves, takes back a request, or turns down an invitation.`,
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Done.' },
    errors: {
      ...SIGNED,
      ...GROUP_NOT_FOUND,
      [HttpStatus.CONFLICT]: {
        MEMBERSHIP_CHANGED:
          'The membership is no longer the one in `expect` (a request approved meanwhile).',
        LAST_OWNER: 'The person is the only owner.',
      },
    },
  })
  @Post('groups/:slug/leave')
  async leave(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Query({ schema: leaveQuerySchema }) query: LeaveQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.api.leave(await this.signer(req, res), slug, query.expect);
  }

  @ApiRoute({
    summary: 'How posts stand, for another server',
    description: `${BETWEEN_SERVERS} Likes and comments of up to 50 posts on groups' or people's walls here, and whether the person likes each; those they may not read are left out.`,
    access: 'public',
    response: {
      status: HttpStatus.OK,
      description: 'The posts.',
      schema: remotePostStatesSchema,
    },
    errors: SIGNED,
  })
  @Post('posts/state')
  async states(
    @Body({ schema: postStatesSchema }) input: PostStatesInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemotePostStates> {
    return this.api.states(await this.signer(req, res), input.uris);
  }

  @ApiRoute({
    summary: 'Like a group post, for another server',
    description: `${BETWEEN_SERVERS} A post or comment on a group's wall the person may read; liking it twice is one like.`,
    access: 'public',
    response: { description: 'Its likes now.', schema: remoteLikesSchema },
    errors: { ...SIGNED, ...POST_NOT_FOUND },
  })
  @Put('posts/like')
  async like(
    @Query({ schema: postUriQuerySchema }) query: PostUriQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteLikes> {
    return this.api.like(await this.signer(req, res), query.uri);
  }

  @ApiRoute({
    summary: 'Take back a like, for another server',
    description: `${BETWEEN_SERVERS} Nothing to take back is fine too.`,
    access: 'public',
    response: { description: 'Its likes now.', schema: remoteLikesSchema },
    errors: { ...SIGNED, ...POST_NOT_FOUND },
  })
  @Delete('posts/like')
  async unlike(
    @Query({ schema: postUriQuerySchema }) query: PostUriQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteLikes> {
    return this.api.unlike(await this.signer(req, res), query.uri);
  }

  @ApiRoute({
    summary: "A post's comments, for another server",
    description: `${BETWEEN_SERVERS} Of a post on a group's or a person's wall here, newest first, as the person may read them.`,
    access: 'public',
    response: { description: 'A page.', schema: remoteCommentPageSchema },
    errors: { ...SIGNED, ...SHARED_POST_NOT_FOUND },
  })
  @Get('posts/comments')
  async comments(
    @Query({ schema: postUriQuerySchema.extend(pageQuerySchema.shape) })
    query: PostUriQuery & PageQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteCommentPage> {
    const { uri, ...page } = query;
    return this.api.comments(await this.signer(req, res), uri, page);
  }

  @ApiRoute({
    summary: 'Who reacted to a comment, for another server',
    description: `${BETWEEN_SERVERS} Of a comment on a group's or a person's wall here the person may read: its reactions counted, and a page of who gave them.`,
    access: 'public',
    response: { description: 'A page.', schema: remoteReactorPageSchema },
    errors: { ...SIGNED, ...SHARED_POST_NOT_FOUND },
  })
  @Get('comments/reactions')
  async reactions(
    @Query({ schema: postUriQuerySchema.extend(pageQuerySchema.shape) })
    query: PostUriQuery & PageQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteReactorPage> {
    const { uri, ...page } = query;
    return this.api.reactions(await this.signer(req, res), uri, page);
  }

  @ApiRoute({
    summary: 'Comment on a group post, for another server',
    description: `${BETWEEN_SERVERS} Active members comment; the post's author is told.`,
    access: 'public',
    response: {
      status: HttpStatus.CREATED,
      description: 'The comment.',
      schema: remoteCommentSchema,
    },
    errors: {
      ...SIGNED,
      ...POST_NOT_FOUND,
      [HttpStatus.FORBIDDEN]: {
        ...NOT_A_MEMBER,
        ...CANNOT_POST_AS,
        ...FORBIDDEN_STICKER,
      },
      ...PICTURES_UNAVAILABLE,
    },
  })
  @Post('posts/comments')
  async comment(
    @Body({ schema: remoteCommentInputSchema }) input: RemoteCommentInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteComment> {
    return this.api.comment(await this.signer(req, res), input);
  }

  @ApiRoute({
    summary: 'Delete a comment, for another server',
    description: `${BETWEEN_SERVERS} One the person wrote.`,
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Done.' },
    errors: {
      ...SIGNED,
      ...POST_NOT_FOUND,
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN: "Someone else's comment.",
      },
    },
  })
  @Delete('comments')
  async deleteComment(
    @Query({ schema: postUriQuerySchema }) query: PostUriQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.api.deleteComment(await this.signer(req, res), query.uri);
  }

  /**
   * Who asks: a person of another server whose key signed the request, one
   * with an address (`SignedRequests.person()`); 401 otherwise.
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
