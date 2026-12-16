import { Body, Controller, Get, HttpStatus, Put } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import { ApiRoute } from '../openapi/api-route.js';
import { E2EE_ACCOUNT_THROTTLE } from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import { E2eeAccounts } from './e2ee-accounts.service.js';
import {
  type PutAccountInput,
  putAccountSchema,
  type PutRecoveryInput,
  putRecoverySchema,
} from './e2ee.schemas.js';
import { type OwnAccountView, ownAccountViewSchema } from './e2ee.views.js';

const KEY_VERSION_CONFLICT = {
  E2EE_KEY_VERSION_CONFLICT:
    'The key version named is not the user’s current one: another device changed the keys. Read the account again.',
};

/**
 * The user's own keys for encrypted messages. Their devices make and check
 * everything here; the server stores it and cannot read a message with it.
 */
@Controller('e2ee/account')
export class E2eeAccountController {
  constructor(private readonly accounts: E2eeAccounts) {}

  @ApiRoute({
    summary: 'The user’s keys for encrypted messages',
    description:
      'Their actor URI, their public key record and their root secret sealed under their recovery key, for a device that has the recovery key to open. `record` and `recovery` are `null` until the user turns encrypted messages on.',
    response: { description: 'The account.', schema: ownAccountViewSchema },
  })
  @Can.Anyone()
  @Get()
  own(@CurrentUser() user: User): Promise<OwnAccountView> {
    return this.accounts.own(user);
  }

  @ApiRoute({
    summary: 'Turn encrypted messages on, or start over with new keys',
    description:
      'The first time: a record of key version 1, with `replacesKeyVersion: null`. To start over (the recovery key is lost): a record of the next key version, naming the one it replaces. What was encrypted to the replaced keys stays unreadable to the user, and their trust marks are deleted. The server checks sizes only; the record’s signature is for other devices to verify.',
    response: { description: 'The account now.', schema: ownAccountViewSchema },
    errors: {
      [HttpStatus.CONFLICT]: KEY_VERSION_CONFLICT,
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        E2EE_RECORD_MISMATCH:
          'The record’s `actor` is not the user’s actor URI.',
      },
    },
  })
  @Can.Anyone()
  @Throttle(E2EE_ACCOUNT_THROTTLE)
  @Put()
  setUp(
    @Body({ schema: putAccountSchema }) input: PutAccountInput,
    @CurrentUser() user: User,
  ): Promise<OwnAccountView> {
    return this.accounts.setUp(user, input);
  }

  @ApiRoute({
    summary: 'Change the recovery key',
    description:
      'The same root secret, sealed under a new recovery key by a device that holds it. The old recovery key opens nothing afterwards.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Stored.' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        E2EE_NOT_SET_UP: 'The user hasn’t turned encrypted messages on.',
      },
      [HttpStatus.CONFLICT]: KEY_VERSION_CONFLICT,
    },
  })
  @Can.Anyone()
  @Throttle(E2EE_ACCOUNT_THROTTLE)
  @Put('recovery')
  changeRecovery(
    @Body({ schema: putRecoverySchema }) input: PutRecoveryInput,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.accounts.changeRecovery(user, input);
  }
}
