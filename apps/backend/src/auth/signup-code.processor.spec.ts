import { Logger } from '@nestjs/common';
import { MailConnectionError, MailSmtpError, type Mailer } from '@nestjs/mail';
import { type Job, UnrecoverableError } from 'bullmq';
import type { MockInstance } from 'vitest';
import type {
  BackgroundJobsSettings,
  ConsumerFailures,
} from '../common/background-jobs.js';
import type { Clock } from '../common/clock.js';
import type { MailSettings } from '../mail/mail-settings.js';
import { AccountExistsMail } from '../mail/account-exists.mail.js';
import { SignupCodeMail } from '../mail/signup-code.mail.js';
import type { PendingSignup, PendingSignups } from './pending-signups.js';
import type { SignupCodes } from './signup-code.js';
import type { SignupCodeJob } from './signup-code.jobs.js';
import { SignupCodeProcessor } from './signup-code.processor.js';

const NOW = Date.parse('2026-12-18T10:00:00Z');

const job = (data: Partial<SignupCodeJob> = {}, attemptsMade = 1) =>
  ({
    id: 'signup-code_abc_1',
    data: { signupId: 'abc', send: 1, ...data },
    attemptsMade,
    opts: { attempts: 6 },
  }) as Job<SignupCodeJob>;

const pending = (fields: Partial<PendingSignup> = {}): PendingSignup => ({
  id: 'abc',
  email: 'ada@example.org',
  username: 'ada',
  locale: 'uk',
  passwordHash: 'x',
  emailTaken: false,
  codeIssuedAt: NOW,
  codeExpiresAt: NOW + 60_000,
  wrongTries: 0,
  sends: 1,
  lastSentAt: NOW,
  createdAt: NOW,
  ...fields,
});

describe('SignupCodeProcessor', () => {
  let log: MockInstance<Logger['log']>;
  beforeEach(() => {
    log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });
  afterEach(() => log.mockRestore());
  const logged = () => log.mock.calls.map(([line]) => String(line));

  const make = ({
    mail = true,
    jobs = true,
    signup = pending(),
    clock = { now: () => NOW },
  }: {
    mail?: boolean;
    jobs?: boolean;
    signup?: PendingSignup | null;
    clock?: { now: () => number };
  } = {}) => {
    const mailer = { send: vi.fn().mockResolvedValue({ messageId: 'm' }) };
    const signups = { get: vi.fn().mockResolvedValue(signup) };
    const codes = { codeFor: vi.fn().mockReturnValue('004213') };
    const failures = { stopped: vi.fn() };
    const processor = new SignupCodeProcessor(
      mailer as unknown as Mailer,
      signups as unknown as PendingSignups,
      codes as unknown as SignupCodes,
      clock as Clock,
      { enabled: mail } satisfies MailSettings,
      { enabled: jobs } satisfies BackgroundJobsSettings,
      failures as unknown as ConsumerFailures,
    );
    return { processor, mailer, signups, codes, failures };
  };

  /** Boots it with a worker whose `run()` does what `run` says. */
  const boot = (
    options: { mail?: boolean; jobs?: boolean; closing?: boolean },
    run: () => Promise<void> = () => new Promise(() => {}),
  ) => {
    const made = make(options);
    const started = vi.fn();
    Object.defineProperty(made.processor, 'worker', {
      value: {
        run: () => (started(), run()),
        closing: options.closing ? Promise.resolve() : undefined,
      },
    });
    made.processor.onApplicationBootstrap();
    return { ...made, started };
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('starts only where mail is on and the background jobs run', () => {
    expect(boot({}).started).toHaveBeenCalledOnce();
    expect(boot({ mail: false }).started).not.toHaveBeenCalled();
    expect(boot({ jobs: false }).started).not.toHaveBeenCalled();
    expect(boot({ mail: false, jobs: false }).started).not.toHaveBeenCalled();
  });

  it('has the process restarted when the worker stops by itself, not on shutdown', async () => {
    const running = boot({}, () => Promise.resolve());
    const closing = boot({ closing: true }, () => Promise.resolve());
    await settle();
    expect(running.failures.stopped).toHaveBeenCalledWith(
      'The mail sender',
      undefined,
    );
    expect(closing.failures.stopped).not.toHaveBeenCalled();
  });

  it("sends the code of the job's send, in the sign-up's language, keyed by the job", async () => {
    const { processor, mailer, signups, codes } = make();
    await processor.process(job());
    expect(signups.get).toHaveBeenCalledWith('abc');
    expect(codes.codeFor).toHaveBeenCalledWith('abc', 1);
    expect(mailer.send).toHaveBeenCalledWith(SignupCodeMail, {
      to: 'ada@example.org',
      data: { code: '004213' },
      locale: 'uk',
      idempotencyKey: 'signup-code_abc_1',
    });
  });

  it('tells the owner of a taken address instead, with no code', async () => {
    const { processor, mailer, codes } = make({
      signup: pending({ emailTaken: true }),
    });
    await processor.process(job());
    expect(codes.codeFor).not.toHaveBeenCalled();
    expect(mailer.send).toHaveBeenCalledWith(AccountExistsMail, {
      to: 'ada@example.org',
      data: {},
      locale: 'uk',
      idempotencyKey: 'signup-code_abc_1',
    });
  });

  it('drops a job whose code has expired, sending nothing', async () => {
    const { processor, mailer } = make({
      signup: pending({ codeExpiresAt: NOW - 1 }),
    });
    await processor.process(job());
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('checks the time once the sign-up is read, which can take a while', async () => {
    let now = NOW;
    const { processor, mailer, signups } = make({ clock: { now: () => now } });
    signups.get.mockImplementation(async () => {
      now = NOW + 61_000;
      return pending();
    });
    await processor.process(job());
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('drops a job for a replaced code or a gone sign-up', async () => {
    const replaced = make({ signup: pending({ sends: 2 }) });
    await replaced.processor.process(job({ send: 1 }));
    expect(replaced.mailer.send).not.toHaveBeenCalled();
    const gone = make({ signup: null });
    await gone.processor.process(job());
    expect(gone.mailer.send).not.toHaveBeenCalled();
  });

  it('logs each mail sent or dropped by its job id, the same line for either mail', async () => {
    await make().processor.process(job());
    await make({ signup: pending({ emailTaken: true }) }).processor.process(
      job(),
    );
    await make({
      signup: pending({ codeExpiresAt: NOW - 1 }),
    }).processor.process(job());
    await make({ signup: null }).processor.process(job());
    expect(logged()).toEqual([
      'Sent signup-code_abc_1',
      'Sent signup-code_abc_1',
      'Dropped signup-code_abc_1: the code expired',
      'Dropped signup-code_abc_1: replaced, or the sign-up is over',
    ]);
  });

  it('logs no mail as sent when sending fails', async () => {
    const { processor, mailer } = make();
    mailer.send.mockRejectedValue(new Error('down'));
    await processor.process(job()).catch(() => {});
    expect(logged()).toEqual([]);
  });

  it('gives up at once on a permanent refusal, without the address in the error', async () => {
    const { processor, mailer } = make();
    mailer.send.mockRejectedValue(
      new MailSmtpError('RCPT TO:<ada@example.org>', {
        code: 550,
        enhancedCode: '5.1.1',
        text: 'User unknown <ada@example.org>',
      }),
    );
    const error = await processor.process(job()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).not.toContain('@');
    expect((error as Error).message).toContain('550');
  });

  it('rethrows a passing failure for the queue to retry, without the address', async () => {
    const { processor, mailer } = make();
    mailer.send.mockRejectedValue(
      new MailConnectionError('connect ECONNREFUSED for ada@example.org', {
        permanent: false,
      }),
    );
    const error = await processor.process(job()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).not.toContain('@');
  });

  it('logs a mail it gives up on, with the reason and without the address', () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    try {
      const { processor } = make();
      processor.onFailed(
        job({}, 1),
        new UnrecoverableError('Sign-up code mail refused: MailSmtpError 550'),
      );
      processor.onFailed(
        job({}, 6),
        new Error('Sign-up code mail failed: MailConnectionError'),
      );
      processor.onFailed(
        job({}, 2),
        new Error('Sign-up code mail failed: MailConnectionError'),
      );
      expect(warn).toHaveBeenCalledTimes(2);
      const lines = warn.mock.calls.map(([line]) => String(line));
      expect(lines[0]).toContain('signup-code_abc_1');
      expect(lines[0]).toContain('550');
      expect(lines.join('\n')).not.toContain('@');
    } finally {
      warn.mockRestore();
    }
  });
});
