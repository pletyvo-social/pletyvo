import { SERVER_BLOCKED } from '../federation/remote-actors.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import { ApiRoute } from '../openapi/api-route.js';
import { SEARCH_ADDRESS_THROTTLE } from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import {
  type DropRequestQuery,
  dropRequestQuerySchema,
  type FriendLookupQuery,
  friendLookupQuerySchema,
  friendParamSchema,
  type FriendRequestInput,
  friendRequestSchema,
  type FriendRequestsQuery,
  friendRequestsQuerySchema,
  type FriendsQuery,
  friendsQuerySchema,
} from './friend.schemas.js';
import {
  type FriendLookup,
  friendLookupSchema,
  type FriendPage,
  friendPageSchema,
  type FriendSummary,
  friendSummarySchema,
  type FriendView,
  friendViewSchema,
} from './friend.views.js';
import { FriendsService } from './friends.service.js';

const PERSON_NOT_FOUND = {
  PROFILE_NOT_FOUND:
    'No local person by that name, or their profile is hidden from the user; or no person known here at that address on another server.',
};
/** For routes that ask the other server of an address on another server. */
const REMOTE_NOT_FOUND = {
  ACTOR_NOT_FOUND: 'The other server has nobody by that name.',
};
const REMOTE_UNREACHABLE = {
  SERVER_UNREACHABLE:
    'The other server didn’t answer, or isn’t a fediverse server, and nobody at that address is known here.',
};
const PERSON_REFUSED = {
  FRIEND_SELF: 'The address is the user’s own.',
};
const NOT_FEDERATED = {
  PROFILE_NOT_FEDERATED:
    'The person is on another server, and other servers can’t see the user’s profile (it is for signed-in people only).',
};
const REQUEST_NOT_FOUND = {
  FRIEND_REQUEST_NOT_FOUND: 'No request between the user and this person.',
};

/**
 * The signed-in user's friends: people who follow each other, here or on
 * other servers.
 */
@Controller('friends')
export class FriendsController {
  constructor(private readonly friends: FriendsService) {}

  @ApiRoute({
    summary: "The signed-in user's friends",
    response: { description: 'A page of friends.', schema: friendPageSchema },
  })
  @Can.Anyone()
  @Get()
  list(
    @Query({ schema: friendsQuerySchema }) query: FriendsQuery,
    @CurrentUser() user: User,
  ): Promise<FriendPage> {
    return this.friends.friends(user, query);
  }

  @ApiRoute({
    summary: 'How many friends and requests the signed-in user has',
    description:
      'For the counts on tabs and menus, and the servers of friends.',
    response: { description: 'The counts.', schema: friendSummarySchema },
  })
  @Can.Anyone()
  @Get('summary')
  summary(@CurrentUser() user: User): Promise<FriendSummary> {
    return this.friends.summary(user);
  }

  @ApiRoute({
    summary: 'Look someone up by address',
    description:
      'Who they are and where the user stands with them, to show before asking them to be friends. Someone on another server is asked of that server (up to a few seconds) and kept here.',
    response: { description: 'The person.', schema: friendLookupSchema },
    errors: {
      [HttpStatus.NOT_FOUND]: { ...PERSON_NOT_FOUND, ...REMOTE_NOT_FOUND },
      [HttpStatus.UNPROCESSABLE_ENTITY]: PERSON_REFUSED,
      [HttpStatus.FORBIDDEN]: SERVER_BLOCKED,
      [HttpStatus.BAD_GATEWAY]: REMOTE_UNREACHABLE,
    },
  })
  @Can.Anyone()
  // An address on another server is asked of that server, as search does.
  @Throttle(SEARCH_ADDRESS_THROTTLE)
  @Get('lookup')
  lookup(
    @Query({ schema: friendLookupQuerySchema }) query: FriendLookupQuery,
    @CurrentUser() user: User,
  ): Promise<FriendLookup> {
    return this.friends.lookup(user, query.address);
  }

  @ApiRoute({
    summary: 'Friend requests',
    description:
      'Those the signed-in user got (`incoming`) or sent and still waits on (`outgoing`).',
    response: { description: 'A page of requests.', schema: friendPageSchema },
  })
  @Can.Anyone()
  @Get('requests')
  requests(
    @Query({ schema: friendRequestsQuerySchema }) query: FriendRequestsQuery,
    @CurrentUser() user: User,
  ): Promise<FriendPage> {
    return this.friends.requests(user, query);
  }

  @ApiRoute({
    summary: 'Ask someone to be friends',
    description:
      'If they already asked the user, they become friends at once. Asking again changes nothing. Someone on another server is asked of that server first, and sent the request there.',
    response: {
      description: 'Where they stand now: `requested` or `friends`.',
      schema: friendViewSchema,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: { ...PERSON_NOT_FOUND, ...REMOTE_NOT_FOUND },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        ...PERSON_REFUSED,
        ...NOT_FEDERATED,
      },
      [HttpStatus.FORBIDDEN]: SERVER_BLOCKED,
      [HttpStatus.BAD_GATEWAY]: REMOTE_UNREACHABLE,
    },
  })
  @Can.Anyone()
  // An address on another server is asked of that server, as search does.
  @Throttle(SEARCH_ADDRESS_THROTTLE)
  @Post('requests')
  request(
    @Body({ schema: friendRequestSchema }) input: FriendRequestInput,
    @CurrentUser() user: User,
  ): Promise<FriendView> {
    return this.friends.request(user, input.address, input.message);
  }

  @ApiRoute({
    summary: 'Accept a friend request',
    description:
      'Accepting one already accepted changes nothing. Someone on another server is told there.',
    response: { description: 'The new friend.', schema: friendViewSchema },
    errors: {
      [HttpStatus.NOT_FOUND]: { ...PERSON_NOT_FOUND, ...REQUEST_NOT_FOUND },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        ...PERSON_REFUSED,
        ...NOT_FEDERATED,
      },
    },
  })
  @Can.Anyone()
  @Post('requests/:person/accept')
  accept(
    @Param('person', { schema: friendParamSchema }) person: string,
    @CurrentUser() user: User,
  ): Promise<FriendView> {
    return this.friends.accept(user, person);
  }

  @ApiRoute({
    summary: 'Take back or turn down a friend request',
    description:
      "Takes back the user's request to the person (`outgoing`), or turns down the person's request to the user (`incoming`). They aren't told; the server of someone on another server is, so it drops the request too. Give the direction the user saw, so a request that came the other way meanwhile is left alone.",
    response: { status: HttpStatus.NO_CONTENT, description: 'Done.' },
    errors: {
      [HttpStatus.NOT_FOUND]: { ...PERSON_NOT_FOUND, ...REQUEST_NOT_FOUND },
    },
  })
  @Can.Anyone()
  @Delete('requests/:person')
  dropRequest(
    @Param('person', { schema: friendParamSchema }) person: string,
    @Query({ schema: dropRequestQuerySchema }) query: DropRequestQuery,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.friends.dropRequest(user, person, query.direction);
  }

  @ApiRoute({
    summary: 'Stop being friends',
    description:
      "Neither follows the other any more. They aren't told; the server of someone on another server is, so it ends the friendship too.",
    response: { status: HttpStatus.NO_CONTENT, description: 'Done.' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...PERSON_NOT_FOUND,
        NOT_FRIENDS: 'The user and this person aren’t friends.',
      },
    },
  })
  @Can.Anyone()
  @Delete(':person')
  unfriend(
    @Param('person', { schema: friendParamSchema }) person: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.friends.unfriend(user, person);
  }
}
