import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';

/** Emails the app sends from its background jobs: sign-up codes. */
export const SIGNUP_MAIL_QUEUE = 'mail';

/**
 * One email for a sign-up, by reference: send number `send` of sign-up
 * `signupId`. The worker reads the address, the language and whether the
 * address already has an account from the sign-up, which expires on its
 * own, and works the code out (`SignupCodes`). So a job left in Redis (no
 * worker running) holds no address and no code.
 */
export interface SignupCodeJob {
  signupId: string;
  send: number;
}

/**
 * How the queue keeps its jobs: tried about 5, 10, 20, 40 and 80 s apart
 * (a mail server down a while, well inside a code's 10 minutes), and gone
 * once done or failed.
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
