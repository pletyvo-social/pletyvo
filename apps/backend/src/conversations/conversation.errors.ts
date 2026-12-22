import { HttpStatus } from '@nestjs/common';
import { AppException } from '../common/app.exception.js';
import { MAX_ATTACHMENT_BYTES } from '../e2ee/e2ee-sizes.js';
import { REQUEST_MESSAGE_LIMIT } from './conversation-options.js';
import type { SendDecision } from './conversation-rules.js';

export const conversationNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'CONVERSATION_NOT_FOUND',
    'errors.messages.conversationNotFound',
  );

export const conversationWithSelf = () =>
  new AppException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'CONVERSATION_WITH_SELF',
    'errors.messages.withSelf',
  );

/** A request is answered by who it was sent to, while it is one. */
export const notYoursToAnswer = () =>
  new AppException(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'errors.http.forbidden');

export const blockSelf = () =>
  new AppException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'BLOCK_SELF',
    'errors.messages.blockSelf',
  );

export const messageNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'MESSAGE_NOT_FOUND',
    'errors.messages.messageNotFound',
  );

export const chatKeyUnknown = () =>
  new AppException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'CHAT_KEY_UNKNOWN',
    'errors.messages.chatKeyUnknown',
  );

export const chatKeyInvalid = () =>
  new AppException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'CHAT_KEY_INVALID',
    'errors.messages.chatKeyInvalid',
  );

/** The person is hidden from other servers, so can write there to their friends alone. */
export const profileNotFederated = () =>
  new AppException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'MESSAGES_PROFILE_NOT_FEDERATED',
    'errors.messages.profileNotFederated',
  );

export const attachmentInvalid = () =>
  new AppException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'ATTACHMENT_INVALID',
    'errors.messages.attachmentInvalid',
  );

/** An upload that is not what a device makes of a file. */
export const uploadInvalid = () =>
  new AppException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'ATTACHMENT_INVALID',
    'errors.messages.uploadInvalid',
  );

export const uploadRequired = () =>
  new AppException(
    HttpStatus.BAD_REQUEST,
    'FILE_REQUIRED',
    'errors.messages.fileRequired',
  );

export const attachmentNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'ATTACHMENT_NOT_FOUND',
    'errors.messages.attachmentNotFound',
  );

export const attachmentTooLarge = () =>
  new AppException(
    HttpStatus.PAYLOAD_TOO_LARGE,
    'ATTACHMENT_TOO_LARGE',
    'errors.messages.attachmentTooLarge',
    // The size people see is of their file, a little under the encrypted one.
    { max: Math.floor(MAX_ATTACHMENT_BYTES / 1_048_576) },
  );

/** The other person's server didn't hand the file over. */
export const attachmentUnavailable = () =>
  new AppException(
    HttpStatus.BAD_GATEWAY,
    'ATTACHMENT_UNAVAILABLE',
    'errors.messages.attachmentUnavailable',
  );

/** A retention changes in a chat, not in a request that waits. */
export const retentionRequest = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    'CHAT_RETENTION_REQUEST',
    'errors.messages.retentionRequest',
  );

/** Why `sendDecision()` refused. Never because of what the other person did. */
export function sendRefused(
  reason: Extract<SendDecision, { allow: false }>['reason'],
): AppException {
  switch (reason) {
    case 'blocked_by_sender':
      return new AppException(
        HttpStatus.FORBIDDEN,
        'MESSAGES_BLOCKED_BY_YOU',
        'errors.messages.blockedByYou',
      );
    case 'request_limit':
      return new AppException(
        HttpStatus.FORBIDDEN,
        'CHAT_REQUEST_LIMIT',
        'errors.messages.requestLimit',
        { max: REQUEST_MESSAGE_LIMIT },
      );
    case 'request_no_files':
      return new AppException(
        HttpStatus.FORBIDDEN,
        'CHAT_REQUEST_NO_FILES',
        'errors.messages.requestNoFiles',
      );
  }
}

/**
 * Reactions go only in a chat both people have taken up, and not from
 * someone who blocked the other.
 */
export const reactionRefused = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    'MESSAGE_REACTION_REFUSED',
    'errors.messages.reactionRefused',
  );
