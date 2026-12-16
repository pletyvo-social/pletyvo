import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Observable } from 'rxjs';
import { attachmentTooLarge } from '../conversations/conversation.errors.js';
import { MAX_ATTACHMENT_BYTES } from '../e2ee/e2ee-sizes.js';

/** The uploaded file, as the interceptor hands it over. */
export interface UploadedBytes {
  buffer: Buffer;
}

/**
 * Reads the `file` of an attachment upload: one file and nothing else, in
 * memory (the storage takes it whole), cut off at the largest encrypted
 * file. One over that is refused in the words of attachments.
 */
@Injectable()
export class AttachmentUpload implements NestInterceptor {
  private readonly file = new (FileInterceptor('file', {
    limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1, fields: 0 },
  }))();

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    try {
      return await this.file.intercept(context, next);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) throw attachmentTooLarge();
      throw error;
    }
  }
}
