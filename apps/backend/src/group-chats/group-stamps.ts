import { Injectable } from '@nestjs/common';
import { Clock } from '../common/clock.js';

/**
 * When this server says something of its group chats to another one, which
 * keeps the latest it heard: each time is later than the last, since two
 * things said within one millisecond would have no order there.
 */
@Injectable()
export class GroupStamps {
  private last = 0;

  constructor(private readonly clock: Clock) {}

  /** Taken before what is said is read: what changes meanwhile is later. */
  next(): string {
    this.last = Math.max(this.clock.now(), this.last + 1);
    return new Date(this.last).toISOString();
  }
}
