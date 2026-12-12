import type { ConfigService } from '@nestjs/config';
import { Clock } from '../common/clock.js';
import type { Env } from '../config/env.schema.js';
import { NotificationStream } from './notification-stream.js';

describe('NotificationStream', () => {
  const config = {
    get: (key: string) =>
      ({ REDIS_URL: 'redis://127.0.0.1:1', REDIS_PREFIX: 'test:' })[key],
  } as unknown as ConfigService<Env, true>;

  it('ends the stream, timers and all, when Redis refuses the subscription', async () => {
    const live = new NotificationStream(config, new Clock());
    // Redis unreachable: subscribing fails.
    vi.spyOn(
      live as unknown as { listen: () => Promise<void> },
      'listen',
    ).mockRejectedValue(new Error('Redis is down'));

    const reader = live
      .stream('user', Date.now() + 60_000, () => Promise.resolve(null))
      .getReader();
    const chunks: string[] = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
    }

    expect(chunks).toEqual([': connected\n\n']);
    // Nothing left for shutdown to end: the stream let go of its timers.
    expect((live as unknown as { open: Set<unknown> }).open.size).toBe(0);
    await live.onModuleDestroy();
  });
});
