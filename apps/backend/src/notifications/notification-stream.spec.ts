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

  it('ends every stream waiting on a subscription that fails, and subscribes again for the next', async () => {
    const live = new NotificationStream(config, new Clock());
    const subscriber = (
      live as unknown as { subscriber: { subscribe: unknown } }
    ).subscriber;
    let refuse: (error: Error) => void = () => {};
    const subscribe = vi
      .spyOn(subscriber as { subscribe: () => Promise<unknown> }, 'subscribe')
      .mockImplementationOnce(
        () => new Promise((_, reject) => (refuse = reject)),
      )
      .mockResolvedValue(1);
    const drain = async (stream: ReadableStream<string>) => {
      const reader = stream.getReader();
      for (;;) if ((await reader.read()).done) return;
    };
    const open = () =>
      live.stream('user', Date.now() + 60_000, () => Promise.resolve(null));

    // Two tabs open while Redis is down: the second joins the first's attempt.
    const first = drain(open());
    const second = drain(open());
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
    refuse(new Error('Redis is down'));
    await Promise.all([first, second]);
    expect(
      (live as unknown as { listeners: Map<unknown, unknown> }).listeners.size,
    ).toBe(0);

    // Redis is back: a new stream subscribes again.
    const third = open().getReader();
    await third.read();
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2));
    await third.cancel();
    await live.onModuleDestroy();
  });
});
