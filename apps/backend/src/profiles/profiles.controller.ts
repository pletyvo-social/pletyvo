import {
  Body,
  Controller,
  type ExecutionContext,
  Get,
  Param,
  Patch,
} from '@nestjs/common';
import { Authenticate, CurrentUser } from '@nestjs/authentication';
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
  type ProfileSettingsView,
  type ProfileView,
  ProfilesService,
} from './profiles.service.js';

/** The raw `:username` (the guard runs before pipes); anything else becomes '' and is refused. */
const usernameOf = (context: ExecutionContext): string =>
  usernameParamSchema
    .catch('')
    .parse(context.switchToHttp().getRequest<Request>().params.username);

/** People's profiles. `me` stands for the signed-in user. */
@Controller('profiles')
export class ProfilesController {
  constructor(private readonly profiles: ProfilesService) {}

  @Can.Anyone()
  @Get('me')
  own(@CurrentUser() user: User): Promise<ProfileView> {
    return this.profiles.own(user);
  }

  @Can.Anyone()
  @Get('me/settings')
  settings(@CurrentUser() user: User): Promise<ProfileSettingsView> {
    return this.profiles.settings(user);
  }

  @Can.Anyone()
  @Patch('me/settings')
  updateSettings(
    @CurrentUser() user: User,
    @Body({ schema: updateSettingsSchema }) input: UpdateSettingsInput,
  ): Promise<ProfileSettingsView> {
    return this.profiles.updateSettings(user, input);
  }

  /** Open to anyone; what's shown depends on who asks and the owner's settings. */
  @Authenticate({ optional: true })
  @Can.Anyone()
  @Get(':username')
  view(
    @Param('username', { schema: usernameParamSchema }) username: string,
    @CurrentUser() viewer: User | undefined,
  ): Promise<ProfileView> {
    return this.profiles.view(username, viewer ?? null);
  }

  /** `me`, or the user's own username; anyone else's is a 403. */
  @Can(ProfilePolicy, 'edit', (context) => [usernameOf(context)])
  @Patch(':username')
  update(
    @CurrentUser() user: User,
    @Body({ schema: updateProfileSchema }) input: UpdateProfileInput,
  ): Promise<ProfileView> {
    return this.profiles.update(user, input);
  }
}
