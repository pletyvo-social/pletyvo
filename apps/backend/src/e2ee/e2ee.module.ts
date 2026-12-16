import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorsModule } from '../actors/actors.module.js';
import { ClockModule } from '../common/clock.js';
import { E2eeAccountController } from './e2ee-account.controller.js';
import { E2eeAccount } from './e2ee-account.entity.js';
import { E2eeAccounts } from './e2ee-accounts.service.js';
import { E2eeTrustMark } from './e2ee-trust-mark.entity.js';

/**
 * Key records for end-to-end encrypted messages: people's public keys,
 * sealed root secrets and trust marks. Knows nothing of conversations or
 * of other servers; those build on it.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([E2eeAccount, E2eeTrustMark]),
    ActorsModule,
    ClockModule,
  ],
  controllers: [E2eeAccountController],
  providers: [E2eeAccounts],
  exports: [E2eeAccounts],
})
export class E2eeModule {}
