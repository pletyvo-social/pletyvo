import type {
  BackgroundJobsSettings,
  ConsumerFailures,
} from '../common/background-jobs.js';
import type { PushSubscriptionsService } from './push-subscriptions.service.js';
import { PushProcessor } from './push.processor.js';
import type { WebPushService } from './web-push.service.js';

describe('PushProcessor', () => {
  /**
   * Boots a processor whose worker's `run()` does what `run` says, with push
   * on or off (`enabled`) and the background jobs on unless `jobs` is false.
   * `closing` stands for the worker closing on shutdown.
   */
  const boot = (
    enabled: boolean,
    run: () => Promise<void>,
    { jobs = true, closing = false } = {},
  ) => {
    const failures = { stopped: vi.fn() };
    const processor = new PushProcessor(
      {} as PushSubscriptionsService,
      { enabled } as WebPushService,
      { enabled: jobs } satisfies BackgroundJobsSettings,
      failures as unknown as ConsumerFailures,
    );
    const started = vi.fn();
    // Not vi.fn(run): a mock handles the promises it returns, hiding the
    // unhandled rejection.
    const worker = {
      run: () => (started(), run()),
      closing: closing ? Promise.resolve() : undefined,
    };
    Object.defineProperty(processor, 'worker', { value: worker });
    processor.onApplicationBootstrap();
    return { started, stopped: failures.stopped };
  };

  /** Node reports unhandled rejections before the next macrotask. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('has the process restarted when the worker fails, leaving no rejection unhandled', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const error = new Error('Worker is already running.');
      const { started, stopped } = boot(true, () => Promise.reject(error));
      await settle();

      expect(started).toHaveBeenCalledOnce();
      expect(unhandled).not.toHaveBeenCalled();
      expect(stopped).toHaveBeenCalledWith('The push sender', error);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('has the process restarted when the worker stops while the app runs', async () => {
    const { stopped } = boot(true, () => Promise.resolve());
    await settle();
    expect(stopped).toHaveBeenCalledWith('The push sender', undefined);
  });

  it('lets the worker stop on shutdown', async () => {
    const { started, stopped } = boot(true, () => Promise.resolve(), {
      closing: true,
    });
    await settle();
    expect(started).toHaveBeenCalledOnce();
    expect(stopped).not.toHaveBeenCalled();
  });

  it('starts no worker where push is off', () => {
    const { started } = boot(false, () => Promise.resolve());
    expect(started).not.toHaveBeenCalled();
  });

  it('starts no worker where the background jobs are off: a worker sends the pushes', () => {
    const { started } = boot(true, () => Promise.resolve(), { jobs: false });
    expect(started).not.toHaveBeenCalled();
  });
});
