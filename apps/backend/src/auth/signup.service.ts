import { HttpStatus, Injectable } from '@nestjs/common';
import { PasswordHasher, type TokenPair } from '@nestjs/authentication';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import { UsersService } from '../users/users.service.js';
import type {
  RegisterInput,
  ResendSignupInput,
  VerifySignupInput,
} from './auth.schemas.js';
import { AuthService } from './auth.service.js';
import type { PendingSignupView } from './auth.views.js';
import { EmailSendLimit } from './email-send-limit.js';
import { type PendingSignup, PendingSignups } from './pending-signups.js';
import { newSignupCode, sameSignupCode } from './signup-code.js';
import { SignupCodeJobs } from './signup-code.jobs.js';
import {
  MAX_SENDS,
  MAX_WRONG_TRIES,
  RESEND_COOLDOWN_MS,
} from './signup-limits.js';

const notFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'SIGNUP_NOT_FOUND',
    'errors.signup.notFound',
  );
const codeExpired = () =>
  new AppException(
    HttpStatus.BAD_REQUEST,
    'CODE_EXPIRED',
    'errors.signup.codeExpired',
  );
const resendTooSoon = () =>
  new AppException(
    HttpStatus.TOO_MANY_REQUESTS,
    'RESEND_TOO_SOON',
    'errors.signup.resendTooSoon',
  );
const resendLimit = () =>
  new AppException(
    HttpStatus.TOO_MANY_REQUESTS,
    'RESEND_LIMIT',
    'errors.signup.resendLimit',
  );
const emailLimit = () =>
  new AppException(
    HttpStatus.TOO_MANY_REQUESTS,
    'EMAIL_LIMIT',
    'errors.signup.emailLimit',
  );

/**
 * Sign-up with an emailed code (REQUIRE_EMAIL_CONFIRMATION): the details
 * wait in Redis (`PendingSignups`) and the account is created only once
 * the code comes back. An address that already has an account gets the
 * same answers as any other, so sign-up doesn't tell who is here: its
 * sign-up can't finish, and its email tells the owner instead of giving a
 * code. Usernames are public, so a taken one is refused at once.
 */
@Injectable()
export class SignupService {
  constructor(
    private readonly auth: AuthService,
    private readonly users: UsersService,
    private readonly actors: ActorsService,
    private readonly hasher: PasswordHasher,
    private readonly signups: PendingSignups,
    private readonly sendLimit: EmailSendLimit,
    private readonly jobs: SignupCodeJobs,
    private readonly clock: Clock,
    private readonly activity: ActivityLog,
  ) {}

  async start(input: RegisterInput): Promise<PendingSignupView> {
    if (await this.actors.findLocal(input.username))
      throw new AppException(
        HttpStatus.CONFLICT,
        'NAME_TAKEN',
        'errors.actors.nameTaken',
      );
    // Hashed for a taken address too: the answer takes as long either way.
    const [emailTaken, passwordHash] = await Promise.all([
      this.users.isEmailTaken(input.email),
      this.hasher.hash(input.password),
    ]);
    if (!(await this.sendLimit.take(input.email))) throw emailLimit();
    const code = newSignupCode();
    const signup = await this.signups.create(
      {
        email: input.email,
        username: input.username,
        locale: this.auth.localeOf(input),
        passwordHash,
        emailTaken,
      },
      code,
    );
    await this.send(signup, code);
    this.activity.record('signup.started', { signupId: signup.id });
    return view(signup);
  }

  async verify({ signupId, code }: VerifySignupInput): Promise<TokenPair> {
    const signup = await this.signups.get(signupId);
    if (!signup) throw notFound();
    if (
      signup.wrongTries >= MAX_WRONG_TRIES ||
      this.clock.now() > signup.codeExpiresAt
    )
      throw codeExpired();
    // A sign-up for a taken address takes no code: it never got one.
    if (signup.emailTaken || !sameSignupCode(signup.codeHash, signupId, code)) {
      const tries = await this.signups.addWrongTry(signupId);
      if (tries === null) throw notFound();
      this.activity.record('signup.code_rejected', { signupId });
      if (tries >= MAX_WRONG_TRIES) throw codeExpired();
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'CODE_INVALID',
        'errors.signup.codeInvalid',
      );
    }
    // One of two right codes at once wins; the other finds it gone.
    if (!(await this.signups.take(signupId))) throw notFound();
    try {
      return await this.auth.createAccount({
        email: signup.email,
        username: signup.username,
        passwordHash: signup.passwordHash,
        locale: signup.locale,
        emailVerifiedAt: new Date(this.clock.now()),
      });
    } catch (error) {
      // Taken meanwhile (someone confirmed first): this sign-up can't
      // finish. Anything else may pass: it can be tried again.
      if (!(error instanceof AppException && error.getStatus() === 409))
        await this.signups.restore(signup);
      throw error;
    }
  }

  async resend({ signupId }: ResendSignupInput): Promise<PendingSignupView> {
    const signup = await this.signups.get(signupId);
    if (!signup) throw notFound();
    // Checked before the address's daily count, so a press too early
    // doesn't use it up; replaceCode() checks again, atomically.
    if (this.clock.now() < signup.lastSentAt + RESEND_COOLDOWN_MS)
      throw resendTooSoon();
    if (signup.sends >= MAX_SENDS) throw resendLimit();
    if (!(await this.sendLimit.take(signup.email))) throw emailLimit();
    const code = newSignupCode();
    const replaced = await this.signups.replaceCode(signupId, code);
    if (replaced === null) throw notFound();
    if (replaced === 'too-soon') throw resendTooSoon();
    if (replaced === 'limit') throw resendLimit();
    await this.send(replaced, code);
    this.activity.record('signup.code_resent', { signupId });
    return view(replaced);
  }

  private send(signup: PendingSignup, code: string): Promise<void> {
    return this.jobs.queue({
      kind: signup.emailTaken ? 'account-exists' : 'code',
      signupId: signup.id,
      send: signup.sends,
      to: signup.email,
      // The owner of a taken address gets no code: that sign-up can't finish.
      code: signup.emailTaken ? '' : code,
      locale: signup.locale,
      expiresAt: signup.codeExpiresAt,
    });
  }
}

function view(signup: PendingSignup): PendingSignupView {
  return {
    signupId: signup.id,
    email: signup.email,
    codeExpiresAt: new Date(signup.codeExpiresAt),
    resendAvailableAt: new Date(signup.lastSentAt + RESEND_COOLDOWN_MS),
  };
}
