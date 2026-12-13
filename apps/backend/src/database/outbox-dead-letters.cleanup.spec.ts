import type { OutboxDeadLetters } from '@nestjs/outbox';
import type { Clock } from '../common/clock.js';
import { OutboxDeadLettersCleanup } from './outbox-dead-letters.cleanup.js';

describe('OutboxDeadLettersCleanup', () => {
  it('deletes the dead letters older than 30 days', async () => {
    const now = Date.UTC(2026, 11, 13);
    const purge = vi.fn(async () => 0);
    const cleanup = new OutboxDeadLettersCleanup(
      { purge } as unknown as OutboxDeadLetters,
      { now: () => now } as Clock,
    );

    await cleanup.run();

    expect(purge).toHaveBeenCalledWith({
      failedBefore: now - 30 * 24 * 60 * 60 * 1000,
    });
  });
});
