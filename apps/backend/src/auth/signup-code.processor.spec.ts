import { MailConnectionError, MailSmtpError, type Mailer } from '@nestjs/mail';
import { type Job, UnrecoverableError } from 'bullmq';
import type {
  BackgroundJobsSettings,
  ConsumerFailures,
} from '../common/background-jobs.js';
import type { Clock } from '../common/clock.js';
import type { MailSettings } from '../mail/mail-settings.js';
import { AccountExistsMail } from '../mail/account-exists.mail.js';
import { SignupCodeMail } from '../mail/signup-code.mail.js';
import type { PendingSignups } from './pending-signups.js';
import type { SignupCodeJob } from './signup-code.jobs.js';
import { SignupCodeProcessor } from './signup-code.processor.js';

const NOW = Date.parse('2026-12-18T10:00:00Z');

const job = (data: Partial<SignupCodeJob> = {}) =>
  ({
    id: 'signup-code_abc_1',
    data: {
      kind: 'code',
      signupId: 'abc',
      send: 1,
      to: 'ada@example.org',
      code: '004213',
      locale: 'uk',
      expiresAt: NOW + 60_000,
      ...data,
    },
  }) as Job<SignupCodeJob>;

describe('SignupCodeProcessor', () => {
  const make = ({
    mail = true,
    jobs = true,
    current = true,
  }: { mail?: boolean; jobs?: boolean; current?: boolean } = {}) => {
    const mailer = { send: vi.fn().mockResolvedValue({ messageId: 'm' }) };
    const signups = { isCurrentSend: vi.fn().mockResolvedValue(current) };
    const failures = { stopped: vi.fn() };
    const processor = new SignupCodeProcessor(
      mailer as unknown as Mailer,
      signups as unknown as PendingSignups,
      { now: () => NOW } as Clock,
      { enabled: mail } satisfies MailSettings,
      { enabled: jobs } satisfies BackgroundJobsSettings,
      failures as unknown as ConsumerFailures,
    );
    return { processor, mailer, signups, failures };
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

  it("sends the code in the sign-up's language, keyed by the job", async () => {
    const { processor, mailer } = make();
    await processor.process(job());
    expect(mailer.send).toHaveBeenCalledWith(SignupCodeMail, {
      to: 'ada@example.org',
      data: { code: '004213' },
      locale: 'uk',
      idempotencyKey: 'signup-code_abc_1',
    });
  });

  it('tells the owner of a taken address instead, with no code', async () => {
    const { processor, mailer } = make();
    await processor.process(job({ kind: 'account-exists' }));
    expect(mailer.send).toHaveBeenCalledWith(AccountExistsMail, {
      to: 'ada@example.org',
      data: {},
      locale: 'uk',
      idempotencyKey: 'signup-code_abc_1',
    });
  });

  it('drops a job whose code has expired, sending nothing', async () => {
    const { processor, mailer } = make();
    await processor.process(job({ expiresAt: NOW - 1 }));
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('drops a job for a replaced code or a gone sign-up', async () => {
    const { processor, mailer, signups } = make({ current: false });
    await processor.process(job({ send: 1 }));
    expect(signups.isCurrentSend).toHaveBeenCalledWith('abc', 1);
    expect(mailer.send).not.toHaveBeenCalled();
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
});
