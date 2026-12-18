import { z } from 'zod';

export const fieldIssueSchema = z
  .object({
    path: z
      .string()
      .describe(
        'Dotted path of the field (`links.0.url`); empty for the body as a whole.',
      ),
    message: z.string().describe("What's wrong, in the request's language."),
  })
  .meta({ id: 'FieldIssue' });
export type FieldIssue = z.infer<typeof fieldIssueSchema>;

/** Every error the API answers with. */
export const errorBodySchema = z
  .object({
    statusCode: z.number().int(),
    errorCode: z
      .string()
      .describe(
        'Stable, for programs: NOT_FOUND, EMAIL_TAKEN, VALIDATION_FAILED, ...',
      ),
    message: z
      .string()
      .describe('For people, in the language of Accept-Language.'),
    issues: z
      .array(fieldIssueSchema)
      .optional()
      .describe('VALIDATION_FAILED only: one entry per invalid field.'),
    block: z
      .object({
        until: z.iso.datetime().describe('When the block ends.'),
        reason: z
          .string()
          .describe("The administrators' reason, as they wrote it."),
      })
      .optional()
      .describe(
        'ACCOUNT_BLOCKED only: the block, told once the password is right.',
      ),
  })
  .meta({ id: 'Error' });
export type ErrorBody = z.infer<typeof errorBodySchema>;

/** What an error body carries beside its code and message, for some codes. */
export type ErrorExtra = Pick<ErrorBody, 'block'>;
