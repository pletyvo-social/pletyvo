import { Injectable, Module } from '@nestjs/common';

/**
 * The time, for code whose behaviour depends on it (token lifetimes, expiry
 * jobs). Tests replace it to move time forward:
 * `.overrideProvider(Clock).useValue(fakeClock)`.
 */
@Injectable()
export class Clock {
  /** Epoch milliseconds. */
  now(): number {
    return Date.now();
  }
}

@Module({ providers: [Clock], exports: [Clock] })
export class ClockModule {}
