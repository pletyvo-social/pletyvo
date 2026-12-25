import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  type StreamableFile,
  UploadedFile,
  UseInterceptors,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { FileInterceptor } from '@nestjs/platform-express';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { ApiRoute } from '../openapi/api-route.js';
import { MEDIA_UPLOAD_THROTTLE } from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import { MAX_UPLOAD_BYTES } from './media-options.js';
import {
  fileKeyParamSchema,
  type UploadInput,
  uploadSchema,
} from './media.schemas.js';
import { MediaService, type UploadedImage } from './media.service.js';
import { type MediaView, mediaViewSchema } from './media.views.js';

@Controller('media')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @ApiRoute({
    summary: 'Upload a picture',
    description:
      'Stored as WebP in two sizes, with all metadata (EXIF and its GPS position, camera, XMP) removed. Attach it within a day (an avatar or cover in `PATCH /api/v1/profiles/me` or `PATCH /api/v1/groups/{slug}`, post images in `mediaIds` of a new post), or it is deleted.',
    upload: {
      field: 'file',
      description: 'JPEG, PNG, WebP or GIF, up to 10 MiB. Never SVG.',
    },
    response: {
      status: HttpStatus.CREATED,
      description: 'The stored picture.',
      schema: mediaViewSchema,
    },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        FILE_REQUIRED: 'No `file` field.',
        INVALID_IMAGE:
          "The file can't be decoded, or it has more than 40 million pixels, or a sticker exceeds 512 × 512.",
      },
      [HttpStatus.PAYLOAD_TOO_LARGE]: {
        PAYLOAD_TOO_LARGE: 'The file is over 10 MiB or a sticker over 512 KiB.',
      },
      [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: {
        UNSUPPORTED_MEDIA_TYPE:
          'Not a JPEG, PNG, WebP or GIF, judged by its bytes. Stickers exclude JPEG. SVG never is.',
      },
    },
  })
  @Throttle(MEDIA_UPLOAD_THROTTLE)
  @Can.Anyone()
  @UseInterceptors(
    FileInterceptor('file', {
      // In memory: the processing reads it whole anyway, and only the
      // stripped variants are ever written.
      limits: {
        fileSize: MAX_UPLOAD_BYTES,
        files: 1,
        fields: 4,
        fieldSize: 8 * 1024,
      },
    }),
  )
  @Post()
  upload(
    @UploadedFile() file: UploadedImage | undefined,
    @Body({ schema: uploadSchema }) input: UploadInput,
    @CurrentUser() user: User,
  ): Promise<MediaView> {
    return this.media.upload(user, file, input);
  }
}

/**
 * The files themselves, at `/media/{key}` outside the API's `/api/v1`
 * (links to them aren't API calls): pictures, and the encrypted files of
 * messages. Not rate limited: a page with many pictures loads them all at
 * once.
 */
@SkipThrottle()
@Controller({ path: 'media', version: VERSION_NEUTRAL })
export class MediaFilesController {
  constructor(private readonly media: MediaService) {}

  @ApiRoute({
    summary: 'A stored file',
    description:
      'The `url` or `smallUrl` of an `Image`, or the `url` of an `AttachmentLink`, when the app serves its files itself (no `MEDIA_PUBLIC_URL`). The path is the stored file’s key, so only a link finds a file, not its id. A picture’s is laid out as Mastodon’s, `{kind}/{id in folders of three}/{variant}/{random token}.webp`: WebP, shown inline. An encrypted file of a message is at `e2ee/{random digits in folders of three}/{more random digits}`: ciphertext only its message’s two people can decrypt, answered as `application/octet-stream` to save, never shown. Both are cacheable for good.',
    access: 'public',
    rateLimited: false,
    response: { description: 'The file.', contentType: 'image/webp' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        MEDIA_NOT_FOUND: 'No such file here.',
      },
    },
  })
  @Get('*key')
  file(
    @Param('key', { schema: fileKeyParamSchema }) key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | undefined> {
    // Nothing in a file runs, even opened on its own.
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return this.media.file(key, req, res);
  }
}
