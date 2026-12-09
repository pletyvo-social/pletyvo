import { z } from 'zod';
import { plainText } from '../common/plain-text.js';
import { strictObject } from '../common/strict-object.js';
import { MAX_POST_LENGTH, POST_VISIBILITIES } from './post-options.js';

const contentSchema = plainText(MAX_POST_LENGTH, { multiline: true });

export const createPostSchema = strictObject({
  content: contentSchema,
  visibility: z.enum(POST_VISIBILITIES).default('public'),
});
export type CreatePostInput = z.infer<typeof createPostSchema>;

/**
 * Only the text changes: who could read a post may already have it (and
 * other servers too), so narrowing its audience afterwards would mislead.
 */
export const updatePostSchema = strictObject({ content: contentSchema });
export type UpdatePostInput = z.infer<typeof updatePostSchema>;

/** `?cursor=<id of the last post seen>&limit=20`, newest first. Unknown parameters are ignored. */
export const pageQuerySchema = z.object({
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type PageQuery = z.infer<typeof pageQuerySchema>;

export const postIdParamSchema = z.uuid();

/** A person's handle or name as typed into a URL; `me` for the viewer. */
export const wallParamSchema = z.string().min(1).max(320);
