import { HttpStatus } from '@nestjs/common';
import { AppException } from '../common/app.exception.js';

/** 401: this sign-in can't go on, the person signs in again. */
export const sessionEnded = () =>
  new AppException(
    HttpStatus.UNAUTHORIZED,
    'SESSION_ENDED',
    'errors.auth.sessionEnded',
  );
