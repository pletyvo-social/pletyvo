import { HttpStatus } from '@nestjs/common';
import { AppException } from '../common/app.exception.js';

// What the code that builds on key records answers with (src/conversations
// and what serves messages): the person themselves hasn't turned messages
// on, the other person hasn't, or a chat key names keys that were replaced.

export const setupRequired = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'E2EE_SETUP_REQUIRED',
    'errors.e2ee.setupRequired',
  );

export const notAvailable = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'E2EE_NOT_AVAILABLE',
    'errors.e2ee.notAvailable',
  );

export const keyVersionStale = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'E2EE_KEY_VERSION_STALE',
    'errors.e2ee.keyVersionStale',
  );
