import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiRoute } from '../openapi/api-route.js';
import type { User } from '../users/user.entity.js';
import { AdminGuard } from './admin.guard.js';
import {
  type BlockInput,
  blockInputSchema,
  moderatedUsernameParamSchema,
  type ModeratedUsersQuery,
  moderatedUsersQuerySchema,
} from './moderation.schemas.js';
import { ModerationService } from './moderation.service.js';
import {
  type ModeratedUser,
  type ModeratedUserPage,
  moderatedUserPageSchema,
  moderatedUserSchema,
} from './moderation.views.js';

const ADMIN_ONLY = {
  ADMIN_ONLY: "The user isn't one of this server's administrators.",
};

/** The errors of a route that acts on one person. */
const ON_A_PERSON = {
  [HttpStatus.FORBIDDEN]: {
    ...ADMIN_ONLY,
    TARGET_IS_ADMIN:
      'The person is an administrator (the user included): administrators are not moderated here.',
  },
  [HttpStatus.NOT_FOUND]: {
    USER_NOT_FOUND: 'No person of this server has that username.',
  },
};

const ANSWER = {
  description:
    'The person now. Repeating what is already so changes nothing and logs nothing.',
  schema: moderatedUserSchema,
};

/**
 * What this server's administrators do to its people. Every route is behind
 * `AdminGuard`, set here once for the class (a test checks that no route
 * under `/admin` goes without it); `@Can.Anyone()` lets the authorization
 * guard hand the decision to it.
 */
@Controller('admin')
@UseGuards(AdminGuard)
@Can.Anyone()
export class ModerationController {
  constructor(private readonly moderation: ModerationService) {}

  @ApiRoute({
    summary: "This server's people, for its administrators",
    description: 'Newest first. Never their email addresses.',
    response: { description: 'A page of people.', schema: moderatedUserPageSchema },
    errors: { [HttpStatus.FORBIDDEN]: ADMIN_ONLY },
  })
  @Get('users')
  list(
    @Query({ schema: moderatedUsersQuerySchema }) query: ModeratedUsersQuery,
  ): Promise<ModeratedUserPage> {
    return this.moderation.list(query);
  }

  @ApiRoute({
    summary: 'Block a person for a while, or change their block',
    description:
      'They are signed out everywhere at once, and until `until` signing in answers `ACCOUNT_BLOCKED` with the reason. Then they sign in again by themselves.',
    response: ANSWER,
    errors: {
      ...ON_A_PERSON,
      [HttpStatus.CONFLICT]: {
        USER_BANNED: 'The person is banned: lift the ban first.',
      },
    },
  })
  @Put('users/:username/block')
  block(
    @CurrentUser() admin: User,
    @Param('username', { schema: moderatedUsernameParamSchema }) username: string,
    @Body({ schema: blockInputSchema }) input: BlockInput,
  ): Promise<ModeratedUser> {
    return this.moderation.block(admin, username, input);
  }

  @ApiRoute({
    summary: 'Lift a block',
    response: ANSWER,
    errors: ON_A_PERSON,
  })
  @Delete('users/:username/block')
  unblock(
    @CurrentUser() admin: User,
    @Param('username', { schema: moderatedUsernameParamSchema }) username: string,
  ): Promise<ModeratedUser> {
    return this.moderation.unblock(admin, username);
  }

  @ApiRoute({
    summary: 'Ban a person',
    description:
      'They are signed out everywhere and refused at sign-in (`ACCOUNT_DISABLED`) until the ban is lifted; a block they had goes. Others see a notice in place of their profile, and no avatar.',
    response: ANSWER,
    errors: ON_A_PERSON,
  })
  @Put('users/:username/ban')
  ban(
    @CurrentUser() admin: User,
    @Param('username', { schema: moderatedUsernameParamSchema }) username: string,
  ): Promise<ModeratedUser> {
    return this.moderation.ban(admin, username);
  }

  @ApiRoute({
    summary: 'Lift a ban',
    response: ANSWER,
    errors: ON_A_PERSON,
  })
  @Delete('users/:username/ban')
  unban(
    @CurrentUser() admin: User,
    @Param('username', { schema: moderatedUsernameParamSchema }) username: string,
  ): Promise<ModeratedUser> {
    return this.moderation.unban(admin, username);
  }

  @ApiRoute({
    summary: 'Give a person the verification mark',
    response: ANSWER,
    errors: ON_A_PERSON,
  })
  @Put('users/:username/verified')
  verify(
    @CurrentUser() admin: User,
    @Param('username', { schema: moderatedUsernameParamSchema }) username: string,
  ): Promise<ModeratedUser> {
    return this.moderation.setVerified(admin, username, true);
  }

  @ApiRoute({
    summary: 'Take the verification mark back',
    response: ANSWER,
    errors: ON_A_PERSON,
  })
  @Delete('users/:username/verified')
  unverify(
    @CurrentUser() admin: User,
    @Param('username', { schema: moderatedUsernameParamSchema }) username: string,
  ): Promise<ModeratedUser> {
    return this.moderation.setVerified(admin, username, false);
  }
}
