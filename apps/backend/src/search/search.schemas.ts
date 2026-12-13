import { z } from 'zod';
import { addressSchema } from '../instance/address.js';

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

/** `GET /search/address`. */
export const addressQuerySchema = z.object({
  address: addressSchema.describe(
    'Whom to find: `@name@server`, here or on another server.',
  ),
});
export type AddressQuery = z.infer<typeof addressQuerySchema>;
