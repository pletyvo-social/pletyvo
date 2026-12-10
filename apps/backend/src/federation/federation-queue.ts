import { Logger } from '@nestjs/common';
import type {
  MessageQueue,
  MessageQueueDepth,
  MessageQueueEnqueueOptions,
  MessageQueueListenOptions,
} from '@fedify/fedify';
import type { RedisMessageQueue } from '@fedify/redis';

/**
 * Fedify's Redis queue, with two things the app needs around it.
 *
 * - A task that throws is logged. Redis' queue also runs tasks from its
 *   pub/sub wake-ups, outside the promise `listen()` returns: a throw there
 *   would be an unhandled rejection, which ends the process. The message is
 *   already off the queue by then, so rethrowing would retry nothing;
 *   Fedify retries failed deliveries itself.
 * - `drain()` waits for the tasks still running, so shutdown doesn't close
 *   the database under them.
 */
export class FederationQueue implements MessageQueue {
  private readonly logger = new Logger('Federation');
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly redis: RedisMessageQueue) {}

  enqueue(message: unknown, options?: MessageQueueEnqueueOptions) {
    return this.redis.enqueue(message, options);
  }

  enqueueMany(
    messages: readonly unknown[],
    options?: MessageQueueEnqueueOptions,
  ): Promise<void> {
    return this.redis.enqueueMany(messages, options);
  }

  getDepth(): Promise<MessageQueueDepth> {
    return this.redis.getDepth();
  }

  listen(
    handler: (message: unknown) => Promise<void> | void,
    options?: MessageQueueListenOptions,
  ): Promise<void> {
    return this.redis.listen((message: unknown) => {
      const task = Promise.resolve()
        .then(() => handler(message))
        .catch((error: unknown) =>
          this.logger.error(
            'A queued federation task failed',
            error instanceof Error ? error.stack : undefined,
          ),
        )
        .finally(() => this.running.delete(task));
      this.running.add(task);
      return task;
    }, options);
  }

  /** Resolves once no task is running. Stop listening first. */
  async drain(): Promise<void> {
    while (this.running.size > 0) await Promise.all(this.running);
  }

  /** Closes the queue's Redis connections. */
  close(): Promise<void> {
    return this.redis[Symbol.asyncDispose]();
  }
}
