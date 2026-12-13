import { Injectable, Logger } from '@nestjs/common';
import { OutboxDeadLetters } from '@nestjs/outbox';
import { Cron } from '@nestjs/schedule';
import { Clock } from '../common/clock.js';

/**
 * How long a message the outbox gave up on stays as a dead letter: long
 * enough to look into why, by its id in the log, or to requeue it
 * (`OutboxDeadLetters.requeue()`) once what failed it is fixed.
 */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Every night, deletes the dead letters older than 30 days, so a failure
 * that lasts doesn't fill the table. Safe to run on every instance at
 * once: it only deletes.
 */
@Injectable()
export class OutboxDeadLettersCleanup {
  private readonly logger = new Logger(OutboxDeadLettersCleanup.name);

  constructor(
    private readonly deadLetters: OutboxDeadLetters,
    private readonly clock: Clock,
  ) {}

  @Cron('23 4 * * *', { name: 'outbox-dead-letters-cleanup' })
  async run(): Promise<number> {
    const deleted = await this.deadLetters.purge({
      failedBefore: this.clock.now() - KEPT_MS,
    });
    if (deleted > 0)
      this.logger.log({ message: 'Old dead letters deleted', deleted });
    return deleted;
  }
}
