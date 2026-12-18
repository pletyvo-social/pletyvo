import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import type {
  BackgroundJobsSettings,
  ConsumerFailures,
} from '../common/background-jobs.js';
import type {
  PushDelivery,
  PushJob,
  PushSubscriptionsService,
} from './push-subscriptions.service.js';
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

  describe('logs', () => {
    const job = {
      id: 'n1_s1',
      data: { notificationId: 'n1', subscriptionId: 's1' },
    } as Job<PushJob>;
    const run = async (outcome: PushDelivery | Error) => {
      const log = vi
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => {});
      const warn = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      try {
        const deliver = vi.fn(() =>
          outcome instanceof Error
            ? Promise.reject(outcome)
            : Promise.resolve(outcome),
        );
        const processor = new PushProcessor(
          { deliver } as unknown as PushSubscriptionsService,
          { enabled: true } as WebPushService,
          { enabled: true },
          {} as ConsumerFailures,
        );
        await processor.process(job).catch(() => {});
        return {
          log: log.mock.calls.map(([line]) => String(line)),
          warn: warn.mock.calls.map(([line]) => String(line)),
        };
      } finally {
        log.mockRestore();
        warn.mockRestore();
      }
    };

    it('each push sent or dropped, by its job id', async () => {
      expect((await run('sent')).log).toEqual(['Sent n1_s1']);
      expect((await run('unneeded')).log).toEqual([
        'Dropped n1_s1: read, or gone',
      ]);
      expect((await run('ended')).log[0]).toMatch(/^Dropped n1_s1 and its/);
      expect((await run('gone')).log[0]).toMatch(/^Dropped n1_s1 and its/);
    });

    it('a refused push as a warning', async () => {
      expect(await run('refused')).toEqual({
        log: [],
        warn: ['The push service refused n1_s1'],
      });
    });

    it('nothing for a push to try again later', async () => {
      expect(await run(new Error('busy'))).toEqual({ log: [], warn: [] });
    });
  });
});
