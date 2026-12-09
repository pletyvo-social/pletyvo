import { i18nIssueMessage } from '@nestjs/i18n';
import { z } from 'zod';

/**
 * `z.strictObject` for request bodies: a field the API doesn't take (a typo,
 * or `username`, which can't change) is a 400 naming that field, not
 * silently ignored.
 */
export function strictObject<T extends z.ZodRawShape>(shape: T) {
  return z.strictObject(shape, {
    error: (issue) =>
      issue.code === 'unrecognized_keys'
        ? i18nIssueMessage('validation.unrecognized_keys')
        : undefined,
  });
}
