import { z } from 'zod';

/** Where and how to upload one file. */
export const uploadLinkSchema = z
  .object({
    path: z
      .string()
      .describe(
        'Names the upload in `uploads` of `POST /walls/{wall}/pending-posts`.',
      ),
    url: z
      .string()
      .describe(
        '`PUT` the file here, with `headers` and no access token. On another host with files in S3.',
      ),
    headers: z.record(z.string(), z.string()),
    expiresAt: z.date().describe('The upload must start before this.'),
  })
  .meta({ id: 'UploadLink' });
export type UploadLink = z.infer<typeof uploadLinkSchema>;
