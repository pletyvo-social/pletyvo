import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { Clock } from '../common/clock.js';
import { UndoneLike } from './undone-like.entity.js';

/**
 * How long an Undo of a Like is remembered: as long as Fedify remembers the
 * activities it processed, and well past its last retry of a Like that
 * failed (ten tries over about half an hour).
 */
const KEPT_MS = 24 * 60 * 60 * 1000;

/**
 * Every hour, forgets the Undos of Likes older than a day. Safe to run on
 * every instance at once: it only deletes.
 */
@Injectable()
export class UndoneLikesCleanup {
  private readonly logger = new Logger(UndoneLikesCleanup.name);

  constructor(
    @InjectRepository(UndoneLike)
    private readonly undone: Repository<UndoneLike>,
    private readonly clock: Clock,
  ) {}

  @Cron('47 * * * *', { name: 'undone-likes-cleanup' })
  async run(): Promise<number> {
    const { affected } = await this.undone.delete({
      createdAt: LessThan(new Date(this.clock.now() - KEPT_MS)),
    });
    const deleted = affected ?? 0;
    if (deleted > 0)
      this.logger.log({ message: 'Old Undos of Likes forgotten', deleted });
    return deleted;
  }
}
