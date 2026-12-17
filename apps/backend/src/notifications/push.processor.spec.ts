import { Logger } from '@nestjs/common';
import type { BackgroundJobsSettings } from '../common/background-jobs.js';
import type { PushSubscriptionsService } from './push-subscriptions.service.js';
import { PushProcessor } from './push.processor.js';
import type { WebPushService } from './web-push.service.js';

describe('PushProcessor', () => {
  /**
   * Boots a processor whose worker's `run()` does what `run` says, with push
   * on or off (`enabled`) and the background jobs on unless `jobs` is false.
   */
  const boot = (enabled: boolean, run: () => Promise<void>, jobs = true) => {
    const processor = new PushProcessor(
      {} as PushSubscriptionsService,
      { enabled } as WebPushService,
      { enabled: jobs } satisfies BackgroundJobsSettings,
    );
    const started = vi.fn();
    // Not vi.fn(run): a mock handles the promises it returns, hiding the
    // unhandled rejection.
    const worker = { run: () => (started(), run()) };
    Object.defineProperty(processor, 'worker', { value: worker });
    processor.onApplicationBootstrap();
    return started;
  };

  afterEach(() => vi.restoreAllMocks());

  it('logs a worker that fails to start instead of leaving the rejection unhandled', async () => {
    const logError = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const started = boot(true, () =>
        Promise.reject(new Error('Worker is already running.')),
      );
      // Node reports unhandled rejections before the next macrotask.
      await new Promise((resolve) => setImmediate(resolve));

      expect(started).toHaveBeenCalledOnce();
      expect(unhandled).not.toHaveBeenCalled();
      expect(logError).toHaveBeenCalledWith(
        'The push worker stopped',
        expect.stringContaining('Worker is already running.'),
      );
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('starts no worker where push is off', () => {
    const started = boot(false, () => Promise.resolve());
    expect(started).not.toHaveBeenCalled();
  });

  it('starts the worker where push and the background jobs are on', () => {
    const started = boot(true, () => Promise.resolve());
    expect(started).toHaveBeenCalledOnce();
  });

  it('starts no worker where the background jobs are off: a worker sends the pushes', () => {
    const started = boot(true, () => Promise.resolve(), false);
    expect(started).not.toHaveBeenCalled();
  });
});
