import { HttpException, type HttpStatus } from '@nestjs/common';
import type { I18nKey } from '@nestjs/i18n';
import type { ErrorExtra, FieldIssue } from './error-body.js';

/**
 * An error meant for the client: a stable `errorCode` for programs and an
 * i18n key for people. `HttpErrorFilter` translates the key into the
 * request's locale.
 *
 * `throw new AppException(HttpStatus.CONFLICT, 'USERNAME_TAKEN', 'errors.auth.usernameTaken')`
 */
export class AppException extends HttpException {
  constructor(
    status: HttpStatus,
    readonly errorCode: string,
    readonly messageKey: I18nKey,
    readonly messageArgs?: Record<string, unknown>,
    /** Per-field problems, already translated (validation). */
    readonly issues?: FieldIssue[],
    /** More of the body, for the codes that have it (`ACCOUNT_BLOCKED`). */
    readonly extra?: ErrorExtra,
  ) {
    super(errorCode, status);
  }
}
