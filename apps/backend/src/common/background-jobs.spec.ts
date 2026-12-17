import { Logger } from '@nestjs/common';
import type { SchedulerRegistry } from '@nestjs/schedule';
import { ConsumerFailures, ScheduledJobsSwitch } from './background-jobs.js';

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

describe('ConsumerFailures', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('logs what stopped and ends the process as SIGTERM does, so it is started again', () => {
    vi.useFakeTimers();
    const fatal = vi
      .spyOn(Logger.prototype, 'fatal')
      .mockImplementation(() => {});
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);

    new ConsumerFailures().stopped(
      'The federation queue',
      new Error('Connection is closed.'),
    );

    expect(fatal).toHaveBeenCalledWith(
      'The federation queue stopped: ending the process, to be started again',
      expect.stringContaining('Connection is closed.'),
    );
    expect(kill).toHaveBeenCalledWith(process.pid, 'SIGTERM');
  });

  it('ends the process after 30 s if the shutdown can’t finish', () => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, 'fatal').mockImplementation(() => {});
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    new ConsumerFailures().stopped('The push sender');

    vi.advanceTimersByTime(29_999);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledWith(1);
  });
});
