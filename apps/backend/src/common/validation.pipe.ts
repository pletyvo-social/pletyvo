import {
  HttpStatus,
  type StandardSchemaValidationPipeOptions,
} from '@nestjs/common';
import { I18nStandardSchemaValidationPipe } from '@nestjs/i18n';
import { AppException, type FieldIssue } from './app.exception.js';

type Issue = Parameters<
  NonNullable<StandardSchemaValidationPipeOptions['exceptionFactory']>
>[0][number];

function pathOf(issue: Issue): string {
  return (issue.path ?? [])
    .map((segment) =>
      String(typeof segment === 'object' ? segment.key : segment),
    )
    .join('.');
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
        issues.map((issue): FieldIssue => ({
          path: pathOf(issue),
          message: issue.message,
        })),
      ),
  });
}
