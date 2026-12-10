import { type CanActivate, HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../common/app.exception.js';
import { Registration } from '../instance/registration.js';

/**
 * Refuses sign-up while the instance takes no new accounts
 * (ALLOW_NEW_USERS=false). Runs before `CaptchaGuard`, so a closed
 * instance spends no call to hCaptcha.
 */
@Injectable()
export class RegistrationOpenGuard implements CanActivate {
  constructor(private readonly registration: Registration) {}

  canActivate(): boolean {
    if (this.registration.open) return true;
    throw new AppException(
      HttpStatus.FORBIDDEN,
      'REGISTRATION_CLOSED',
      'errors.auth.registrationClosed',
    );
  }
}
