import {
  HttpStatus,
  type StandardSchemaValidationPipeOptions,
} from '@nestjs/common';
import { I18nStandardSchemaValidationPipe } from '@nestjs/i18n';
import { z } from 'zod';
import { AppException } from './app.exception.js';
import type { FieldIssue } from './error-body.js';

type Issue = Parameters<
  NonNullable<StandardSchemaValidationPipeOptions['exceptionFactory']>
>[0][number];

function pathOf(issue: Issue): string[] {
  return (issue.path ?? []).map((segment) =>
    String(typeof segment === 'object' ? segment.key : segment),
  );
}

/** Zod's issue for fields a strict object doesn't take: one per object, listing them. */
const unrecognizedKeys = z.object({
  code: z.literal('unrecognized_keys'),
  keys: z.array(z.string()),
});

/** One entry per field, so an unexpected field is reported under its own name. */
function fieldIssues(issue: Issue): FieldIssue[] {
  const path = pathOf(issue);
  const unrecognized = unrecognizedKeys.safeParse(issue);
  if (unrecognized.success) {
    return unrecognized.data.keys.map((key) => ({
      path: [...path, key].join('.'),
      message: issue.message,
    }));
  }
  return [{ path: path.join('.'), message: issue.message }];
}

/**
 * Validates `@Body({ schema })`, `@Param(..., { schema })` and the like
 * against their Zod (any Standard Schema) schema. A failure is a 400
 * VALIDATION_FAILED with one translated message per field; the input itself
 * is never echoed back.
 */
export function createValidationPipe(): I18nStandardSchemaValidationPipe {
  return new I18nStandardSchemaValidationPipe({
    exceptionFactory: (issues) =>
      new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_FAILED',
        'errors.validation.failed',
        undefined,
        issues.flatMap(fieldIssues),
      ),
  });
}
