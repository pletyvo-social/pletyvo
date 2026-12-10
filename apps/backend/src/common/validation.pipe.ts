import {
  HttpStatus,
  StandardSchemaValidationPipe,
  type StandardSchemaValidationPipeOptions,
} from '@nestjs/common';
import { i18nIssueMessage, translateStandardSchemaIssues } from '@nestjs/i18n';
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

/**
 * The issues in the request's language: the schema's own `i18nIssueMessage()`
 * key, else the catalog's key for the issue code (`validation.too_small`),
 * which the library looks up only for a field. Anything left (an issue code
 * the catalog lacks, or a problem with the whole value: a path parameter, a
 * body that isn't an object) says `validation.invalid`, not Zod's English.
 */
function translated(issues: readonly Issue[]): Issue[] {
  return translateStandardSchemaIssues(issues).map((issue, index) => {
    // An issue it couldn't translate comes back as it was.
    if (issue !== issues[index]) return issue;
    const generic = {
      ...issue,
      message: i18nIssueMessage('validation.invalid'),
    };
    const [result] = translateStandardSchemaIssues([generic]);
    return result === generic ? issue : result;
  });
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
export function createValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({
    exceptionFactory: (issues) =>
      new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_FAILED',
        'errors.validation.failed',
        undefined,
        translated(issues).flatMap(fieldIssues),
      ),
  });
}
