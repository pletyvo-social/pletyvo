import { Logger } from '@nestjs/common';
import type { SchedulerRegistry } from '@nestjs/schedule';
import { ScheduledJobsSwitch } from './background-jobs.js';

describe('ScheduledJobsSwitch', () => {
  /** Two started jobs, as the scheduler leaves them at bootstrap. */
  const started = () => {
    const jobs = ['nightly-cleanup', 'hourly-cleanup'].map(
      (name) => [name, { stop: vi.fn() }] as const,
    );
    const registry = {
      getCronJobs: () => new Map(jobs),
    } as unknown as SchedulerRegistry;
    return { registry, stops: jobs.map(([, job]) => job.stop) };
  };

  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  it('leaves every job running where the background jobs are on', () => {
    const { registry, stops } = started();

    new ScheduledJobsSwitch(
      { enabled: true },
      registry,
    ).onApplicationBootstrap();

    for (const stop of stops) expect(stop).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^Background jobs on/),
    );
  });

  it('stops every job where they are off, and says so once', () => {
    const { registry, stops } = started();

    new ScheduledJobsSwitch(
      { enabled: false },
      registry,
    ).onApplicationBootstrap();

    for (const stop of stops) expect(stop).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^Background jobs off \(BACKGROUND_JOBS=false\)/),
    );
  });
});
