import { HttpStatus } from '@nestjs/common';
import { AppException } from '../common/app.exception.js';
import { MAX_GROUP_MEMBERS } from '../e2ee/e2ee-sizes.js';

/** No such chat, or not the viewer's: which of the two is not told. */
export const groupUnavailable = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'GROUP_CHAT_UNAVAILABLE',
    'errors.groupChat.unavailable',
  );

/**
 * The members, their keys or the name changed since the device read them:
 * it reads the chat again and repeats what it did.
 */
export const groupStale = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'GROUP_CHAT_STALE',
    'errors.groupChat.stale',
  );

export const groupFull = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'GROUP_CHAT_FULL',
    'errors.groupChat.full',
    { max: MAX_GROUP_MEMBERS },
  );

export const memberExists = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'GROUP_CHAT_MEMBER_EXISTS',
    'errors.groupChat.memberExists',
  );

/** A key record that names someone else than who sent it. */
export const recordNotTheirs = () =>
  new AppException(
    HttpStatus.BAD_REQUEST,
    'E2EE_RECORD_INVALID',
    'errors.http.badRequest',
  );

/** The chat is on another server, which didn't answer. */
export const chatServerSilent = (server: string | null) =>
  new AppException(
    HttpStatus.BAD_GATEWAY,
    'REMOTE_SERVER_UNREACHABLE',
    'errors.groupChat.serverSilent',
    { server },
  );

/** The person's server is no Pletyvo server, or an older one. */
export const serverUnsupported = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'GROUP_CHAT_SERVER_UNSUPPORTED',
    'errors.groupChat.serverUnsupported',
  );

/** Only the owner's to do; or the owner leaving, who deletes the chat instead. */
export const groupForbidden = () =>
  new AppException(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'errors.http.forbidden');
