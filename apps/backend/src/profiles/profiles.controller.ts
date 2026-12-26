import {
  Body,
  Controller,
  type ExecutionContext,
  Get,
  HttpStatus,
  Param,
  Patch,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { User } from '../users/user.entity.js';
import { ProfilePolicy } from './profile.policy.js';
import {
  type UpdateProfileInput,
  type UpdateSettingsInput,
  updateProfileSchema,
  updateSettingsSchema,
  usernameParamSchema,
} from './profile.schemas.js';
import {
  type ProfileFederationView,
  profileFederationViewSchema,
  type ProfileSettingsView,
  profileSettingsViewSchema,
  type ProfileView,
  profileViewSchema,
} from './profile.views.js';
import { SERVER_BLOCKED } from '../federation/remote-actors.js';
import { FollowsService } from '../follows/follows.service.js';
import { ApiRoute } from '../openapi/api-route.js';
import { ThrottleAddress } from '../rate-limit/rate-limit.module.js';
import { ProfilesService } from './profiles.service.js';
import { RemotePeopleService } from './remote-people.service.js';

/** The raw `:username` (the guard runs before pipes); anything else becomes '' and is refused. */
const usernameOf = (context: ExecutionContext): string =>
  usernameParamSchema
    .catch('')
    .parse(context.switchToHttp().getRequest<Request>().params.username);

/**
 * People's profiles. `me` stands for the signed-in user; `@name@server`, a
 * person of another server (RemotePeopleService).
 */
@Controller('profiles')
export class ProfilesController {
  constructor(
    private readonly profiles: ProfilesService,
    private readonly remote: RemotePeopleService,
    private readonly follows: FollowsService,
  ) {}

  @ApiRoute({
    summary: "The signed-in user's own profile",
    description: 'Every field, birth date and its visibility included.',
    response: { description: 'The profile.', schema: profileViewSchema },
  })
  @Can.Anyone()
  @Get('me')
  own(@CurrentUser() user: User): Promise<ProfileView> {
    return this.profiles.own(user);
  }

  @ApiRoute({
    summary: "The signed-in user's privacy and language settings",
    response: {
      description: 'The settings.',
      schema: profileSettingsViewSchema,
    },
  })
  @Can.Anyone()
  @Get('me/settings')
  settings(@CurrentUser() user: User): Promise<ProfileSettingsView> {
    return this.profiles.settings(user);
  }

  @ApiRoute({
    summary: 'How many other servers the signed-in user is connected to',
    description:
      'For "Friends from N other servers see you": people on other servers who follow the user, or whom the user follows.',
    response: {
      description: 'The count.',
      schema: profileFederationViewSchema,
    },
  })
  @Can.Anyone()
  @Get('me/federation')
  async federation(@CurrentUser() user: User): Promise<ProfileFederationView> {
    return {
      remoteServerCount: await this.follows.remoteServerCount(user.actorId),
    };
  }

  @ApiRoute({
    summary: 'Change settings',
    description: 'Only the fields sent change; at least one is required.',
    response: {
      description: 'The settings now.',
      schema: profileSettingsViewSchema,
    },
  })
  @Can.Anyone()
  @Patch('me/settings')
  updateSettings(
    @CurrentUser() user: User,
    @Body({ schema: updateSettingsSchema }) input: UpdateSettingsInput,
  ): Promise<ProfileSettingsView> {
    return this.profiles.updateSettings(user, input);
  }

  @ApiRoute({
    summary: "A person's profile",
    description:
      "Open to anyone; what it shows depends on who asks and the owner's settings. `:username` may be the address of a person of another server (`@name@server`), for people signed in here: their page is asked of their server in the user's name, and shows what it shows them. While it is silent, what their public actor document carries (`unreachable`); for a server that doesn't answer for its people, the basics (`elsewhere`).",
    access: 'optional',
    response: { description: 'The profile.', schema: profileViewSchema },
    errors: {
      [HttpStatus.FORBIDDEN]: SERVER_BLOCKED,
      [HttpStatus.NOT_FOUND]: {
        PROFILE_NOT_FOUND:
          'No local person by that name, or their profile is for signed-in people or friends only and the viewer is not signed in (signed in and no friend: `friendsOnly`). For an address of another server: not signed in, nobody there by that name, or their server hides their profile from the user.',
      },
      [HttpStatus.BAD_GATEWAY]: {
        SERVER_UNREACHABLE:
          "The server of an address of another server didn't answer, and nobody by that address is known here (one known shows what is known here instead, `unreachable`).",
      },
    },
  })
  @Can.Anyone()
  @ThrottleAddress({ param: 'username' })
  @Get(':username')
  view(
    @Param('username', { schema: usernameParamSchema }) username: string,
    @CurrentUser() viewer: User | undefined,
  ): Promise<ProfileView> {
    // `@name@server` of another server: asked there, in the viewer's name.
    if (this.remote.address(username))
      return this.remote.view(viewer ?? null, username);
    return this.profiles.view(username, viewer ?? null);
  }

  @ApiRoute({
    summary: 'Change the profile',
    description:
      "`:username` is `me` or the user's own username. Only the fields sent change; `null` clears one.",
    response: { description: 'The profile now.', schema: profileViewSchema },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        INVALID_MEDIA:
          '`avatarMediaId` or `coverMediaId` is not a picture of that kind the user uploaded.',
      },
      [HttpStatus.FORBIDDEN]: { FORBIDDEN: "It's someone else's profile." },
    },
  })
  @Can(ProfilePolicy, 'edit', (context) => [usernameOf(context)])
  @Patch(':username')
  update(
    // Checked by the policy above; declared here so it is validated and documented.
    @Param('username', { schema: usernameParamSchema }) _username: string,
    @CurrentUser() user: User,
    @Body({ schema: updateProfileSchema }) input: UpdateProfileInput,
  ): Promise<ProfileView> {
    return this.profiles.update(user, input);
  }
}
