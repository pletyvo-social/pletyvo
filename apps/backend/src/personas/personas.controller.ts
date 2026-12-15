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
import { groupParamSchema } from '../groups/group.schemas.js';
import { ApiRoute } from '../openapi/api-route.js';
import { PERSONA_CREATE_THROTTLE } from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import {
  type CreatePersonaInput,
  createPersonaSchema,
  type DeletePersonaQuery,
  deletePersonaQuerySchema,
  personaParamSchema,
  type UpdatePersonaInput,
  updatePersonaSchema,
} from './persona.schemas.js';
import {
  type PersonaList,
  personaListSchema,
  type PersonaView,
  personaViewSchema,
} from './persona.views.js';
import { PersonasService } from './personas.service.js';

const GROUP_NOT_FOUND = { GROUP_NOT_FOUND: 'No local group by that name.' };
const NOT_A_MEMBER = {
  NOT_A_MEMBER: "The user isn't an active member of the group.",
};
const PERSONA_NOT_FOUND = {
  PERSONA_NOT_FOUND:
    "No such persona, or (to change it) it isn't the user's, it was deleted, or they're no longer in its group.",
};

/**
 * Personas: profiles people make for one group each, and write there as.
 * `:name` is a persona's name (`p_…`) or handle.
 */
@Controller()
export class PersonasController {
  constructor(private readonly personas: PersonasService) {}

  @ApiRoute({
    summary: "The user's personas in a group",
    description:
      'Their live personas there, for the "post as" choice. Active members only: who left the group has theirs back when they return.',
    response: { description: 'Their personas.', schema: personaListSchema },
    errors: {
      [HttpStatus.FORBIDDEN]: NOT_A_MEMBER,
      [HttpStatus.NOT_FOUND]: GROUP_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Get('groups/:slug/personas/mine')
  mine(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @CurrentUser() user: User,
  ): Promise<PersonaList> {
    return this.personas.mine(user, slug);
  }

  @ApiRoute({
    summary: 'Make a persona in a group',
    description:
      'A profile of the user\'s that lives in this group only, with its own name, avatar and bio, to write there as. Active members, while the group allows personas, up to 3 each.',
    response: {
      status: HttpStatus.CREATED,
      description: 'The new persona.',
      schema: personaViewSchema,
    },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        INVALID_MEDIA: '`avatarMediaId` is not an avatar picture the user uploaded.',
      },
      [HttpStatus.FORBIDDEN]: {
        ...NOT_A_MEMBER,
        PERSONAS_OFF: "The group's admins turned personas off.",
      },
      [HttpStatus.NOT_FOUND]: GROUP_NOT_FOUND,
      [HttpStatus.CONFLICT]: {
        PERSONA_LIMIT: 'The user has 3 live personas in the group already.',
      },
    },
  })
  @Throttle(PERSONA_CREATE_THROTTLE)
  @Can.Anyone()
  @Post('groups/:slug/personas')
  create(
    @Param('slug', { schema: groupParamSchema }) slug: string,
    @Body({ schema: createPersonaSchema }) input: CreatePersonaInput,
    @CurrentUser() user: User,
  ): Promise<PersonaView> {
    return this.personas.create(user, slug, input);
  }

  @ApiRoute({
    summary: 'A persona',
    description:
      "Its card, for anyone. Who plays it (`writtenBy`) only for who may know: its owner, the group's moderators, and its members when the owner allows. A deleted one says so (`deleted`); it keeps its name, bio and avatar, unless what it wrote was deleted with it.",
    access: 'optional',
    response: { description: 'The persona.', schema: personaViewSchema },
    errors: { [HttpStatus.NOT_FOUND]: PERSONA_NOT_FOUND },
  })
  @Can.Anyone()
  @Get('personas/:name')
  view(
    @Param('name', { schema: personaParamSchema }) name: string,
    @CurrentUser() viewer: User | undefined,
  ): Promise<PersonaView> {
    return this.personas.view(name, viewer ?? null);
  }

  @ApiRoute({
    summary: 'Change a persona',
    description:
      'Its owner, while a member of its group. Only the fields sent change.',
    response: { description: 'The persona now.', schema: personaViewSchema },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        INVALID_MEDIA: '`avatarMediaId` is not an avatar picture the user uploaded.',
      },
      [HttpStatus.NOT_FOUND]: PERSONA_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Patch('personas/:name')
  update(
    @Param('name', { schema: personaParamSchema }) name: string,
    @Body({ schema: updatePersonaSchema }) input: UpdatePersonaInput,
    @CurrentUser() user: User,
  ): Promise<PersonaView> {
    return this.personas.update(user, name, input);
  }

  @ApiRoute({
    summary: 'Delete a persona',
    description:
      "For good, by its owner while a member of its group: nobody writes as it again. What it wrote stays under its name, or, with `withPosts`, goes too, and its name, bio and avatar with it.",
    response: { status: HttpStatus.NO_CONTENT, description: 'Deleted.' },
    errors: { [HttpStatus.NOT_FOUND]: PERSONA_NOT_FOUND },
  })
  @Can.Anyone()
  @Delete('personas/:name')
  remove(
    @Param('name', { schema: personaParamSchema }) name: string,
    @Query({ schema: deletePersonaQuerySchema }) query: DeletePersonaQuery,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.personas.remove(user, name, query);
  }
}
