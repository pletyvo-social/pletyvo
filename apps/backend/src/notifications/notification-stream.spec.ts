import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Clock } from '../common/clock.js';
import type { Env } from '../config/env.schema.js';
import { NotificationStream } from './notification-stream.js';

describe('NotificationStream', () => {
  const config = {
    get: (key: string) =>
      ({ REDIS_URL: 'redis://127.0.0.1:1', REDIS_PREFIX: 'test:' })[key],
  } as unknown as ConfigService<Env, true>;
  /** A sign-in no administrator has ended. */
  const session = { generation: 1, stillValid: () => Promise.resolve(true) };

  /** A stream service whose Redis subscriber says yes to everything. */
  function subscribed() {
    const live = new NotificationStream(config, new Clock());
    const internals = live as unknown as {
      publisher: { publish: (...args: unknown[]) => Promise<number> };
      subscriber: {
        subscribe: () => Promise<unknown>;
        unsubscribe: () => Promise<unknown>;
        emit: (event: string, ...args: unknown[]) => boolean;
      };
      open: Set<unknown>;
    };
    vi.spyOn(internals.subscriber, 'subscribe').mockResolvedValue(1);
    vi.spyOn(internals.subscriber, 'unsubscribe').mockResolvedValue(0);
    return { live, internals };
  }

  it('keeps no one waiting on a publish while Redis is unreachable, and reports its failure', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    try {
      const live = new NotificationStream(config, new Clock());

      // ioredis would hold the command through ~20 reconnection attempts
      // (over a minute): a read or dismissal waiting on it would answer late.
      const published = await Promise.race([
        live.publish('user', { event: 'removed' }).then(() => 'published'),
        new Promise((resolve) => setTimeout(() => resolve('waiting'), 1000)),
      ]);
      expect(published).toBe('published');

      // Given up at shutdown: the failure is logged, not left unhandled.
      await live.onModuleDestroy();
      await vi.waitFor(() =>
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('Publishing a notification event failed'),
        ),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('ends the stream, timers and all, when Redis refuses the subscription', async () => {
    const live = new NotificationStream(config, new Clock());
    // Redis unreachable: subscribing fails.
    vi.spyOn(
      live as unknown as { listen: () => Promise<void> },
      'listen',
    ).mockRejectedValue(new Error('Redis is down'));

    const reader = live
      .stream('user', Date.now() + 60_000, () => Promise.resolve(null), session)
      .getReader();
    const chunks: string[] = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
    }

    // Nothing sent: the client never took it for a live stream.
    expect(chunks).toEqual([]);
    // Nothing left for shutdown to end: the stream let go of its timers.
    expect((live as unknown as { open: Set<unknown> }).open.size).toBe(0);
    await live.onModuleDestroy();
  });

  it('says it is connected only once the subscription is in place', async () => {
    const live = new NotificationStream(config, new Clock());
    const subscriber = (
      live as unknown as { subscriber: { subscribe: unknown } }
    ).subscriber;
    let accept: (count: number) => void = () => {};
    const subscribe = vi
      .spyOn(subscriber as { subscribe: () => Promise<unknown> }, 'subscribe')
      .mockImplementationOnce(
        () => new Promise((resolve) => (accept = resolve)),
      );

    const reader = live
      .stream('user', Date.now() + 60_000, () => Promise.resolve(null), session)
      .getReader();
    let first: string | undefined;
    const reading = reader.read().then(({ value }) => (first = value));
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
    // Still subscribing: no bytes, so the client doesn't think it's live yet.
    await new Promise((resolve) => setImmediate(resolve));
    expect(first).toBeUndefined();

    accept(1);
    await reading;
    expect(first).toBe(': connected\n\n');
    await reader.cancel();
    await live.onModuleDestroy();
  });

  it('sends nothing and starts no heartbeat for a stream ended while subscribing', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const live = new NotificationStream(config, new Clock());
      const subscriber = (
        live as unknown as { subscriber: { subscribe: unknown } }
      ).subscriber;
      let accept: (count: number) => void = () => {};
      const subscribe = vi
        .spyOn(subscriber as { subscribe: () => Promise<unknown> }, 'subscribe')
        .mockImplementationOnce(
          () => new Promise((resolve) => (accept = resolve)),
        );
      const open = () =>
        live
          .stream('user', Date.now() + 60_000, () => Promise.resolve(null), session)
          .getReader();

      // One tab is left by its client, the other ended by shutdown, both
      // while Redis is still subscribing.
      const left = open();
      const shutDown = open();
      await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
      await left.cancel();
      live.beforeApplicationShutdown();
      expect(await shutDown.read()).toEqual({ done: true, value: undefined });

      accept(1);
      await new Promise((resolve) => setImmediate(resolve));
      expect(vi.getTimerCount()).toBe(0);
      expect((live as unknown as { open: Set<unknown> }).open.size).toBe(0);
      await live.onModuleDestroy();
    } finally {
      vi.useRealTimers();
    }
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
      live.stream('user', Date.now() + 60_000, () => Promise.resolve(null), session);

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

  it('ends every stream when the subscriber connection drops, and subscribes again for the next', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const live = new NotificationStream(config, new Clock());
      const internals = live as unknown as {
        subscriber: {
          subscribe: () => Promise<unknown>;
          unsubscribe: () => Promise<unknown>;
          emit: (event: string) => boolean;
        };
        open: Set<unknown>;
        listeners: Map<unknown, unknown>;
        subscriptions: Map<unknown, unknown>;
      };
      const subscribe = vi
        .spyOn(internals.subscriber, 'subscribe')
        .mockResolvedValue(1);
      const unsubscribe = vi
        .spyOn(internals.subscriber, 'unsubscribe')
        .mockResolvedValue(0);
      const open = () =>
        live
          .stream('user', Date.now() + 60_000, () => Promise.resolve(null), session)
          .getReader();

      // Two tabs, live on one subscription.
      const tabs = [open(), open()];
      for (const tab of tabs)
        expect((await tab.read()).value).toBe(': connected\n\n');
      expect(subscribe).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(2);

      // Redis restarts: what is published until ioredis subscribes again is
      // lost, so the streams end rather than look live.
      internals.subscriber.emit('close');
      for (const tab of tabs)
        expect(await tab.read()).toEqual({ done: true, value: undefined });
      expect(vi.getTimerCount()).toBe(0);
      expect(internals.open.size).toBe(0);
      expect(internals.listeners.size).toBe(0);
      expect(internals.subscriptions.size).toBe(0);
      expect(unsubscribe).toHaveBeenCalledTimes(1);

      // A tab connecting again subscribes anew, not on the old subscription.
      const again = open();
      expect((await again.read()).value).toBe(': connected\n\n');
      expect(subscribe).toHaveBeenCalledTimes(2);
      await again.cancel();
      await live.onModuleDestroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends the person's open streams on an ended event (one with no generation: all), rendering nothing", async () => {
    const live = new NotificationStream(config, new Clock());
    const internals = live as unknown as {
      subscriber: {
        subscribe: () => Promise<unknown>;
        unsubscribe: () => Promise<unknown>;
        emit: (event: string, ...args: unknown[]) => boolean;
      };
      open: Set<unknown>;
    };
    vi.spyOn(internals.subscriber, 'subscribe').mockResolvedValue(1);
    vi.spyOn(internals.subscriber, 'unsubscribe').mockResolvedValue(0);
    const render = vi.fn(() => Promise.resolve('data\n\n'));
    const reader = live
      .stream('user', Date.now() + 60_000, render, session)
      .getReader();
    expect((await reader.read()).value).toBe(': connected\n\n');

    // What endFor() publishes, as another instance's would arrive.
    internals.subscriber.emit(
      'message',
      'test:notifications:user',
      JSON.stringify({ event: 'ended' }),
    );

    expect(await reader.read()).toEqual({ done: true, value: undefined });
    expect(render).not.toHaveBeenCalled();
    expect(internals.open.size).toBe(0);
    await live.onModuleDestroy();
  });

  it('ends only the streams of sign-ins older than the generation an ended event names', async () => {
    const { live, internals } = subscribed();
    const older = live.stream('user', Date.now() + 60_000, () => Promise.resolve(null), session).getReader();
    const newer = live
      .stream('user', Date.now() + 60_000, () => Promise.resolve(null), { ...session, generation: 2 })
      .getReader();
    expect((await older.read()).value).toBe(': connected\n\n');
    expect((await newer.read()).value).toBe(': connected\n\n');

    // A ban raised the generation to 2; the person signed in again after the unban.
    internals.subscriber.emit(
      'message',
      'test:notifications:user',
      JSON.stringify({ event: 'ended', generation: 2 }),
    );

    expect(await older.read()).toEqual({ done: true, value: undefined });
    expect(internals.open.size).toBe(1);
    await newer.cancel();
    await live.onModuleDestroy();
  });

  it('ends a stream whose sign-in was ended while it subscribed, saying nothing', async () => {
    const { live } = subscribed();

    const reader = live
      .stream('user', Date.now() + 60_000, () => Promise.resolve(null), {
        generation: 1,
        stillValid: () => Promise.resolve(false),
      })
      .getReader();

    expect(await reader.read()).toEqual({ done: true, value: undefined });
    await live.onModuleDestroy();
  });

  it("ends this instance's streams at once, and fails when Redis won't take the event for the others", async () => {
    const { live, internals } = subscribed();
    vi.spyOn(internals.publisher, 'publish').mockRejectedValue(new Error('Redis is down'));
    const reader = live.stream('user', Date.now() + 60_000, () => Promise.resolve(null), session).getReader();
    expect((await reader.read()).value).toBe(': connected\n\n');

    await expect(live.endFor('user', 2)).rejects.toThrow('Redis is down');

    expect(await reader.read()).toEqual({ done: true, value: undefined });
    await live.onModuleDestroy();
  });
});
