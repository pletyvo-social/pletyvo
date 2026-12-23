import { SERVER_BLOCKED } from '../federation/remote-actors.js';
import { Body, Controller, Get, HttpStatus, Param, Put } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import {
  type TrustMarkInput,
  trustMarkInputSchema,
} from '../e2ee/e2ee.schemas.js';
import { type KeyRecordView, keyRecordViewSchema } from '../e2ee/e2ee.views.js';
import { ApiRoute } from '../openapi/api-route.js';
import { E2EE_KEYS_THROTTLE } from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import { handleParamSchema } from './message.schemas.js';
import { MessagesService } from './messages.service.js';

export const PERSON_NOT_FOUND = {
  PROFILE_NOT_FOUND:
    'No local person by that name, or their profile is hidden from the user; or no person at that address on another server.',
  ACTOR_NOT_FOUND: 'The other server has nobody by that name.',
};
export const PERSON_SELF = {
  CONVERSATION_WITH_SELF: 'The handle is the user’s own.',
};
export const REMOTE_UNREACHABLE = {
  SERVER_UNREACHABLE:
    'The other server didn’t answer, and nobody at that address is known here; or it didn’t answer for the person’s key record, and none is kept here.',
};
export const NOT_AVAILABLE =
  'The person hasn’t turned encrypted messages on, their server doesn’t offer them (it runs other software), or they blocked the user (which is not told apart).';
export const PROFILE_NOT_FEDERATED = {
  MESSAGES_PROFILE_NOT_FEDERATED:
    'The person is on another server and isn’t the user’s friend, and the user’s profile is hidden from other servers (visible to people signed in here, and to the user’s friends elsewhere): nothing is asked of or sent to another server in their name.',
};

/**
 * Other people's keys for encrypted messages, and the user's own marks
 * of which of them their devices accepted.
 */
@Controller('e2ee')
export class E2eeKeysController {
  constructor(private readonly messages: MessagesService) {}

  @ApiRoute({
    summary: 'Someone’s public key record',
    description:
      'Their current record, to wrap a chat key to, with every trust mark the user has about them. The device verifies the record’s signature and compares it with its marks: none at all is a first contact, a mark of its own for this record means it was accepted before, anything else that the person’s keys changed. The record of a person on another server is read from that server, in the user’s name, when the one kept here is older than five minutes; while that server can’t be reached, the one kept here is answered.',
    response: {
      description: 'The record and the user’s marks.',
      schema: keyRecordViewSchema,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...PERSON_NOT_FOUND,
        E2EE_NOT_AVAILABLE: NOT_AVAILABLE,
      },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        ...PERSON_SELF,
        ...PROFILE_NOT_FEDERATED,
      },
      [HttpStatus.FORBIDDEN]: SERVER_BLOCKED,
      [HttpStatus.BAD_GATEWAY]: REMOTE_UNREACHABLE,
    },
  })
  @Can.Anyone()
  @Throttle(E2EE_KEYS_THROTTLE)
  @Get('keys/:handle')
  keyRecord(
    @Param('handle', { schema: handleParamSchema }) handle: string,
    @CurrentUser() user: User,
  ): Promise<KeyRecordView> {
    return this.messages.keyRecord(user, handle);
  }

  @ApiRoute({
    summary: 'Accept a key version of someone',
    description:
      'Stores the user’s trust mark for one key version of that person, made by their device: every device of theirs then recognises the record. The same mark again changes nothing. The server can’t make a mark that a device would take for its own.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Stored.' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        ...PERSON_NOT_FOUND,
        E2EE_NOT_AVAILABLE:
          'This server has no record of that key version for the person.',
      },
      [HttpStatus.UNPROCESSABLE_ENTITY]: PERSON_SELF,
    },
  })
  @Can.Anyone()
  @Throttle(E2EE_KEYS_THROTTLE)
  @Put('trust/:handle')
  trust(
    @Param('handle', { schema: handleParamSchema }) handle: string,
    @Body({ schema: trustMarkInputSchema }) input: TrustMarkInput,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.messages.trust(user, handle, input);
  }
}
