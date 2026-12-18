import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Locale } from '../i18n/locales.js';

/** Emails the app sends from its background jobs: sign-up codes. */
export const SIGNUP_MAIL_QUEUE = 'mail';

/** One code email. `send` is the sign-up's send number this code has. */
export interface SignupCodeJob {
  signupId: string;
  send: number;
  to: string;
  code: string;
  locale: Locale;
  /** Epoch ms: past it, the code is no use and the email isn't sent. */
  expiresAt: number;
}

/**
 * How the queue keeps its jobs: tried about 5, 10, 20, 40 and 80 s apart
 * (a mail server down a while, well inside a code's 10 minutes), and gone
 * once done or failed, since a job holds the address and the code.
 */
export const SIGNUP_MAIL_JOB_OPTIONS = {
  attempts: 6,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: true,
  removeOnFail: true,
};

/** Queues code emails for `SignupCodeProcessor`. */
@Injectable()
export class SignupCodeJobs {
  constructor(
    @InjectQueue(SIGNUP_MAIL_QUEUE)
    private readonly mail: Queue<SignupCodeJob>,
  ) {}

  async queue(job: SignupCodeJob): Promise<void> {
    await this.mail.add('signup-code', job, {
      // Queued once per code, however often this runs. BullMQ refuses ':'.
      jobId: `signup-code_${job.signupId}_${job.send}`,
    });
  }
}
