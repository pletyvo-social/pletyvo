import type { ConsumerFailures } from '../common/background-jobs.js';
import { FederationService } from './federation.service.js';

describe('FederationService', () => {
  /**
   * A service whose queue's `startQueue()` does what `start` says, with the
   * background jobs on unless `jobs` is false. No Redis: only what
   * onApplicationBootstrap() reads is there.
   */
  const boot = (start: (signal: AbortSignal) => Promise<void>, jobs = true) => {
    const failures = { stopped: vi.fn() };
    const startQueue = vi.fn(
      (_: unknown, { signal }: { signal: AbortSignal }) => start(signal),
    );
    const stopping = new AbortController();
    const service = Object.create(
      FederationService.prototype,
    ) as FederationService;
    Object.assign(service as object, {
      federation: { startQueue },
      stopping,
      jobs: { enabled: jobs },
      failures: failures as unknown as ConsumerFailures,
    });
    service.onApplicationBootstrap();
    return { startQueue, stopped: failures.stopped, stopping };
  };

  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('has the process restarted when the queue fails to start', async () => {
    const error = new Error('Connection is closed.');
    const { stopped } = boot(() => Promise.reject(error));
    await settle();
    expect(stopped).toHaveBeenCalledWith('The federation queue', error);
  });

  it('has the process restarted when the queue stops while the app runs', async () => {
    const { stopped } = boot(() => Promise.resolve());
    await settle();
    expect(stopped).toHaveBeenCalledWith('The federation queue', undefined);
  });

  it('lets the queue stop on shutdown', async () => {
    const { stopped, stopping } = boot(
      (signal) =>
        new Promise((resolve) =>
          signal.addEventListener('abort', () => resolve()),
        ),
    );
    stopping.abort();
    await settle();
    expect(stopped).not.toHaveBeenCalled();
  });

  it('takes no tasks where the background jobs are off', () => {
    const { startQueue } = boot(() => Promise.resolve(), false);
    expect(startQueue).not.toHaveBeenCalled();
  });
});
