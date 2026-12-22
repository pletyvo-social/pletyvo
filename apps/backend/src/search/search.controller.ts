import { SERVER_BLOCKED } from '../federation/remote-actors.js';
import { Controller, Get, HttpStatus, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import { ApiRoute } from '../openapi/api-route.js';
import { type PostPage, postPageSchema } from '../posts/post.views.js';
import { SEARCH_ADDRESS_THROTTLE } from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import {
  type AddressQuery,
  addressQuerySchema,
  type SearchQuery,
  searchQuerySchema,
} from './search.schemas.js';
import {
  type PersonPage,
  personPageSchema,
  type PersonResult,
  personResultSchema,
} from './search.views.js';
import { SearchService } from './search.service.js';

/**
 * Search for signed-in people: people and posts here, and anyone on
 * another server by address. Groups: `GET /groups?query=`.
 */
@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @ApiRoute({
    summary: 'Find people',
    description:
      'By part of the username or display name, case ignored: people here, and people of other servers this one already knows. Newest accounts first.',
    response: { description: 'A page of people.', schema: personPageSchema },
  })
  @Can.Anyone()
  @Get('people')
  people(
    @Query({ schema: searchQuerySchema }) query: SearchQuery,
    @CurrentUser() user: User,
  ): Promise<PersonPage> {
    return this.search.people(user, query);
  }

  @ApiRoute({
    summary: 'Find posts',
    description:
      'By part of the text, case ignored: the posts the user may read, newest first, without comments (read under their post) or the posts meant to stay on their wall (`wall_only`).',
    response: { description: 'A page of posts.', schema: postPageSchema },
  })
  @Can.Anyone()
  @Get('posts')
  posts(
    @Query({ schema: searchQuerySchema }) query: SearchQuery,
    @CurrentUser() user: User,
  ): Promise<PostPage> {
    return this.search.posts(user, query);
  }

  @ApiRoute({
    summary: 'Find someone by address',
    description:
      'A person or group at `@name@server`. One on another server is asked of that server (up to a few seconds) and kept here, so it can be shown and followed.',
    response: {
      description: 'Who is at the address.',
      schema: personResultSchema,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ACTOR_NOT_FOUND: 'Nobody has that name on that server.',
      },
      [HttpStatus.FORBIDDEN]: SERVER_BLOCKED,
      [HttpStatus.BAD_GATEWAY]: {
        SERVER_UNREACHABLE:
          'The server didn’t answer, or isn’t a fediverse server.',
      },
    },
  })
  @Can.Anyone()
  @Throttle(SEARCH_ADDRESS_THROTTLE)
  @Get('address')
  address(
    @Query({ schema: addressQuerySchema }) query: AddressQuery,
    @CurrentUser() user: User,
  ): Promise<PersonResult> {
    return this.search.address(user, query.address);
  }
}
