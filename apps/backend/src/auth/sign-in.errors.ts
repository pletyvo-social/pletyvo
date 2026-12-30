import { HttpStatus } from '@nestjs/common';
import { CAPTCHA_ERRORS } from '../captcha/captcha.guard.js';

const REGISTRATION_CLOSED = {
  REGISTRATION_CLOSED:
    'The instance takes no new accounts (ALLOW_NEW_USERS=false).',
};
const SIGNUP_NOT_FOUND = {
  SIGNUP_NOT_FOUND:
    'No such sign-up: it expired (an hour after it began), was finished, or never existed.',
};
const EMAIL_LIMIT = {
  EMAIL_LIMIT: 'The address got 10 codes in the last day; try again later.',
};

/**
 * What signing up and in can answer besides success, for `@ApiRoute()`: the
 * same for the web app's routes and the phone app's. `caller` is the 403 of
 * a route whose caller isn't the app it is for; each of the two checks that
 * in its own way.
 */
export const signInErrors = (caller: Record<string, string>) => ({
  register: {
    ...CAPTCHA_ERRORS,
    [HttpStatus.CONFLICT]: {
      EMAIL_TAKEN:
        'An account already uses this email (only without REQUIRE_EMAIL_CONFIRMATION).',
      NAME_TAKEN: 'The username is taken (or reserved).',
    },
    [HttpStatus.FORBIDDEN]: { ...REGISTRATION_CLOSED, ...caller },
    [HttpStatus.TOO_MANY_REQUESTS]: EMAIL_LIMIT,
  },
  verify: {
    [HttpStatus.NOT_FOUND]: SIGNUP_NOT_FOUND,
    [HttpStatus.BAD_REQUEST]: {
      CODE_INVALID: 'Not the code that was sent. The code still works.',
      CODE_EXPIRED:
        'The code is older than 10 minutes or took 5 wrong tries: `register/resend` sends a new one.',
    },
    [HttpStatus.CONFLICT]: {
      EMAIL_TAKEN: 'Someone else confirmed this email first.',
      NAME_TAKEN: 'Someone else took this username first.',
    },
    [HttpStatus.FORBIDDEN]: { ...REGISTRATION_CLOSED, ...caller },
  },
  resend: {
    ...CAPTCHA_ERRORS,
    [HttpStatus.NOT_FOUND]: SIGNUP_NOT_FOUND,
    [HttpStatus.TOO_MANY_REQUESTS]: {
      RESEND_TOO_SOON: 'Less than a minute since the last code.',
      RESEND_LIMIT: 'The sign-up sent its 5 codes: start again.',
      ...EMAIL_LIMIT,
    },
    [HttpStatus.FORBIDDEN]: { ...REGISTRATION_CLOSED, ...caller },
  },
  login: {
    ...CAPTCHA_ERRORS,
    [HttpStatus.UNAUTHORIZED]: {
      INVALID_CREDENTIALS: 'No account has this email and password.',
    },
    [HttpStatus.FORBIDDEN]: {
      ACCOUNT_DISABLED: 'The account is banned on this server.',
      ACCOUNT_BLOCKED:
        'An administrator blocked the account for a while: `block` says until when, and why. Told only for the right password.',
      ...caller,
    },
  },
});
