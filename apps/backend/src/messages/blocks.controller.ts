import { SERVER_BLOCKED } from '../federation/remote-actors.js';
import {
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import { ApiRoute } from '../openapi/api-route.js';
import { E2EE_KEYS_THROTTLE } from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import {
  PERSON_NOT_FOUND,
  REMOTE_UNREACHABLE,
} from './e2ee-keys.controller.js';
import {
  type BlockListQuery,
  blockListQuerySchema,
  handleParamSchema,
} from './message.schemas.js';
import { type BlockList, blockListSchema } from './message.views.js';
import { MessagesService } from './messages.service.js';

const BLOCK_SELF = { BLOCK_SELF: 'The handle is the user’s own.' };

/**
 * The people the signed-in user blocked. In this version a block stops
 * messages only: posts, comments and friend requests are untouched.
 */
@Controller('blocks')
export class BlocksController {
  constructor(private readonly messages: MessagesService) {}

  @ApiRoute({
    summary: 'The people the user blocked',
    description: 'The newest block first.',
    response: { description: 'A page of them.', schema: blockListSchema },
  })
  @Can.Anyone()
  @Get()
  list(
    @Query({ schema: blockListQuerySchema }) query: BlockListQuery,
    @CurrentUser() user: User,
  ): Promise<BlockList> {
    return this.messages.blocks(user, query);
  }

  @ApiRoute({
    summary: 'Block someone',
    description:
      'Nothing about messages is taken from them any more: they can’t open a conversation with the user or read the user’s key record, and what they send in a conversation they have is kept for them alone, also after the block is taken back. They are not told. A request of theirs that waits for the user is declined. What both already have stays readable. Blocking them again changes nothing.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Blocked.' },
    errors: {
      [HttpStatus.NOT_FOUND]: PERSON_NOT_FOUND,
      [HttpStatus.UNPROCESSABLE_ENTITY]: BLOCK_SELF,
      [HttpStatus.FORBIDDEN]: SERVER_BLOCKED,
      [HttpStatus.BAD_GATEWAY]: REMOTE_UNREACHABLE,
    },
  })
  @Can.Anyone()
  @Throttle(E2EE_KEYS_THROTTLE)
  @Put(':handle')
  block(
    @Param('handle', { schema: handleParamSchema }) handle: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.messages.block(user, handle);
  }

  @ApiRoute({
    summary: 'Take a block back',
    description:
      'Things are as before the block, except that what the person sent meanwhile never arrives. Someone who isn’t blocked is answered the same.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Not blocked.' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        PROFILE_NOT_FOUND:
          'No local person by that name, or their profile is hidden from the user; or nobody at that address on another server is known here.',
      },
      [HttpStatus.UNPROCESSABLE_ENTITY]: BLOCK_SELF,
    },
  })
  @Can.Anyone()
  @Delete(':handle')
  unblock(
    @Param('handle', { schema: handleParamSchema }) handle: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.messages.unblock(user, handle);
  }
}
