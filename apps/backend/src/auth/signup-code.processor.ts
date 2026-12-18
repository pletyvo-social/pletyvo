import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { MailError, Mailer } from '@nestjs/mail';
import { type Job, UnrecoverableError } from 'bullmq';
import {
  BACKGROUND_JOBS,
  type BackgroundJobsSettings,
  ConsumerFailures,
} from '../common/background-jobs.js';
import { Clock } from '../common/clock.js';
import { MAIL_SETTINGS, type MailSettings } from '../mail/mail-settings.js';
import { AccountExistsMail } from '../mail/account-exists.mail.js';
import { SignupCodeMail } from '../mail/signup-code.mail.js';
import { PendingSignups } from './pending-signups.js';
import { SignupCodes } from './signup-code.js';
import { SIGNUP_MAIL_QUEUE, type SignupCodeJob } from './signup-code.jobs.js';

/**
 * Sends queued sign-up codes; the queue tries a failed one again later.
 * Runs only where mail is on (SMTP_HOST) and where the background jobs run
 * (BACKGROUND_JOBS): elsewhere codes are only queued, for a worker to send.
 * A code that expired or was replaced (a resend, or the sign-up confirmed
 * or gone) is dropped unsent. Errors it throws carry no address: BullMQ
 * keeps their message (`failedReason`), and a mail given up on is logged.
 * So is each mail sent or dropped, by its job id
 * (`signup-code_<signup id>_<send>`): never the address, nor which of the
 * two mails it was, which would tell whether the address has an account.
 */
@Processor(SIGNUP_MAIL_QUEUE, { concurrency: 5, autorun: false })
export class SignupCodeProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(SignupCodeProcessor.name);

  constructor(
    private readonly mailer: Mailer,
    private readonly signups: PendingSignups,
    private readonly codes: SignupCodes,
    private readonly clock: Clock,
    @Inject(MAIL_SETTINGS) private readonly mail: MailSettings,
    @Inject(BACKGROUND_JOBS) private readonly jobs: BackgroundJobsSettings,
    private readonly failures: ConsumerFailures,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    if (!this.mail.enabled || !this.jobs.enabled) return;
    // Started by hand, as PushProcessor is: a run ends only when the worker
    // closes on shutdown; any other end restarts the process.
    const ended = (error?: unknown) => {
      if (!this.worker.closing) this.failures.stopped('The mail sender', error);
    };
    this.worker.run().then(() => ended(), ended);
  }

  async process(job: Job<SignupCodeJob>): Promise<void> {
    const { signupId, send } = job.data;
    const signup = await this.signups.get(signupId);
    // Gone (confirmed, or its hour over), or a later code replaced this one.
    if (signup?.sends !== send) {
      this.logger.log(`Dropped ${job.id}: replaced, or the sign-up is over`);
      return;
    }
    // Read after the lookup, which may have taken a while.
    if (this.clock.now() > signup.codeExpiresAt) {
      this.logger.log(`Dropped ${job.id}: the code expired`);
      return;
    }
    try {
      // Over SMTP, a retry keeps the Message-ID: receivers drop a duplicate.
      const delivery = {
        to: signup.email,
        locale: signup.locale,
        idempotencyKey: job.id,
      };
      // The owner of a taken address gets no code: that sign-up can't finish.
      if (signup.emailTaken)
        await this.mailer.send(AccountExistsMail, { ...delivery, data: {} });
      else
        await this.mailer.send(SignupCodeMail, {
          ...delivery,
          data: { code: this.codes.codeFor(signupId, send) },
        });
    } catch (error) {
      if (!(error instanceof MailError)) throw new Error('Sending failed');
      // The class and the reply code only: the message may hold the address.
      const reason = `${error.name}${error.code === undefined ? '' : ` ${error.code}`}`;
      if (error.permanent)
        throw new UnrecoverableError(`Sign-up code mail refused: ${reason}`);
      throw new Error(`Sign-up code mail failed: ${reason}`);
    }
    this.logger.log(`Sent ${job.id}`);
  }

  /**
   * Logs a mail the queue gives up on (refused for good, or out of tries),
   * which it then removes: the job id and the reason, never the address.
   */
  @OnWorkerEvent('failed')
  onFailed(job: Job<SignupCodeJob> | undefined, error: Error): void {
    if (!job) return;
    const last =
      error instanceof UnrecoverableError ||
      job.attemptsMade >= (job.opts.attempts ?? 1);
    if (last) this.logger.warn(`Gave up on ${job.id}: ${error.message}`);
  }
}
