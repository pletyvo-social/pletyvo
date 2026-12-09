import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Clock } from '../common/clock.js';
import { PostgresRefreshTokenStore } from './refresh-token.store.js';

/**
 * Once a day, deletes the tokens and revocations of families past their
 * absolute end. Safe to run on every instance at once: it only deletes.
 */
@Injectable()
export class RefreshTokenCleanup {
  private readonly logger = new Logger(RefreshTokenCleanup.name);

  constructor(
    private readonly store: PostgresRefreshTokenStore,
    private readonly clock: Clock,
  ) {}

  @Cron('17 4 * * *', { name: 'refresh-token-cleanup' })
  async run(): Promise<void> {
    const deleted = await this.store.deleteExpired(new Date(this.clock.now()));
    this.logger.log('Expired refresh token families deleted', deleted);
  }
}
