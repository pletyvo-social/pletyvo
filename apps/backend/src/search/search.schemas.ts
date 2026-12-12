import { i18nIssueMessage } from '@nestjs/i18n';
import { z } from 'zod';

const textSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .describe('What to look for: part of a name, a username or a post.');

const cursorSchema = z
  .uuid()
  .optional()
  .describe('`nextCursor` from the previous page; leave out for the first.');

const limitSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(50)
  .default(20)
  .describe('Items per page.');

/** `GET /search/people` and `GET /search/posts`. */
export const searchQuerySchema = z.object({
  q: textSchema,
  cursor: cursorSchema,
  limit: limitSchema,
});
export type SearchQuery = z.infer<typeof searchQuerySchema>;

/**
 * `@name@server`, as people write a handle: the leading `@` may be left
 * out, and case doesn't matter. A server is a host name, with a port only
 * for tests and development. Both cases are in the character classes, not
 * an `i` flag: the pattern is published in the OpenAPI document, where
 * patterns have no flags.
 */
const ADDRESS_PATTERN =
  /^@?([^@\s/:]{1,100})@((?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?::\d{1,5})?)$/;

export interface Address {
  name: string;
  /** Lower-case. */
  host: string;
}

/** `GET /search/address`. */
export const addressQuerySchema = z.object({
  address: z
    .string()
    .trim()
    .max(320)
    .regex(ADDRESS_PATTERN, i18nIssueMessage('validation.address.format'))
    .transform((address): Address => {
      const [, name, host] = ADDRESS_PATTERN.exec(address)!;
      return { name, host: host.toLowerCase() };
    })
    .describe('Whom to find: `@name@server`, here or on another server.'),
});
export type AddressQuery = z.infer<typeof addressQuerySchema>;
