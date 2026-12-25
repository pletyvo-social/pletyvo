import { z } from 'zod';
import { strictObject } from '../common/strict-object.js';

/** The folder uploads wait in, as they came, until they are processed. */
export const TO_PROCESS = 'to_process';

/**
 * What a post's photos and videos may be uploaded as, with the extension
 * each gets. The browser's word for it: the worker checks the bytes.
 */
export const UPLOAD_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
} as const;
export type UploadType = keyof typeof UPLOAD_EXTENSIONS;

const VIDEO_EXTENSIONS = ['mp4', 'mov', 'webm'];

/** `POST /uploads`. */
export const uploadRequestSchema = strictObject({
  type: z
    .enum(Object.keys(UPLOAD_EXTENSIONS) as [UploadType, ...UploadType[]])
    .describe('The file’s type; the upload must be sent with it.'),
  size: z
    .int()
    .positive()
    .describe('The file’s size in bytes; the upload must be exactly as long.'),
});
export type UploadRequest = z.infer<typeof uploadRequestSchema>;

/** An upload's `path`, as `POST /uploads` gives it. */
export const uploadPathSchema = z
  .string()
  .regex(
    new RegExp(
      `^${TO_PROCESS}/[0-9a-f-]{36}/[0-9a-f]{32}\\.(${Object.values(UPLOAD_EXTENSIONS).join('|')})$`,
    ),
    'Not the path of an upload',
  );

/** Whether an upload was announced as a video. */
export const isVideoPath = (path: string): boolean =>
  VIDEO_EXTENSIONS.includes(path.slice(path.lastIndexOf('.') + 1));
