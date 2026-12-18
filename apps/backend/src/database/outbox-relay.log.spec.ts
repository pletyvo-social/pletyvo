import { Logger } from '@nestjs/common';
import { OutboxEvents, type OutboxMessage } from '@nestjs/outbox';
import { OutboxRelayLog } from './outbox-relay.log.js';

describe('OutboxRelayLog', () => {
  const message = {
    id: '0193f0c0-0000-7000-8000-000000000001',
    topic: 'post.created',
    payload: { postId: 'p1' },
  } as unknown as OutboxMessage;

  it('logs each message handled, by topic and id, and nothing else', () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    try {
      const events = new OutboxEvents();
      new OutboxRelayLog(events).onModuleInit();
      events.emit({
        type: 'published',
        message,
        transport: 'handlers',
        durationMs: 12.4,
      });
      events.emit({
        type: 'retry-scheduled',
        message,
        transport: 'handlers',
        error: new Error('down'),
        attempt: 1,
        delayMs: 1000,
      });
      events.onApplicationShutdown();
      expect(log.mock.calls).toEqual([
        ['Handled post.created 0193f0c0-0000-7000-8000-000000000001 in 12 ms'],
      ]);
    } finally {
      log.mockRestore();
    }
  });
});
