import { Logger } from '@nestjs/common';
import type { RedisMessageQueue } from '@fedify/redis';
import { FederationQueue } from './federation-queue.js';

/** Hands every listened handler to the test, as Redis' queue would call it. */
function fakeRedisQueue() {
  const handlers: ((message: unknown) => Promise<void> | void)[] = [];
  const queue = {
    listen: (handler: (message: unknown) => Promise<void> | void) => {
      handlers.push(handler);
      return Promise.resolve();
    },
  } as unknown as RedisMessageQueue;
  return { queue, run: (message: unknown) => handlers[0](message) };
}

describe('FederationQueue', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs a task that throws instead of rejecting', async () => {
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const { queue, run } = fakeRedisQueue();
    await new FederationQueue(queue).listen(() => {
      throw new Error('boom');
    });
    await expect(run('message')).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      'A queued federation task failed',
      expect.stringContaining('boom'),
    );
  });

  it('drains the tasks still running', async () => {
    const { queue, run } = fakeRedisQueue();
    const federationQueue = new FederationQueue(queue);
    let finish!: () => void;
    let done = false;
    await federationQueue.listen(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            done = true;
            resolve();
          };
        }),
    );
    void run('message');
    let drained = false;
    const draining = federationQueue.drain().then(() => (drained = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);
    finish();
    await draining;
    expect(done).toBe(true);
  });
});
