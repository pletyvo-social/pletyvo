import {
  Body,
  Controller,
  HttpStatus,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { ApiRoute } from '../openapi/api-route.js';
import { MEDIA_UPLOAD_THROTTLE } from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import { type UploadRequest, uploadRequestSchema } from './uploads.schemas.js';
import { UploadsService } from './uploads.service.js';
import { type UploadLink, uploadLinkSchema } from './uploads.views.js';

@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @ApiRoute({
    summary: 'Get a link to upload a photo or a video of a new post',
    description:
      'The file goes straight to the storage: `PUT` it to `url`. Then name its `path` in `uploads` of `POST /walls/{wall}/pending-posts`, which has it checked, converted and published. Pictures for anything else go to `POST /media`.',
    response: {
      status: HttpStatus.CREATED,
      description: 'The link, for this one file.',
      schema: uploadLinkSchema,
    },
    errors: {
      [HttpStatus.PAYLOAD_TOO_LARGE]: {
        PAYLOAD_TOO_LARGE:
          'A photo over 10 MiB, or a video over the server’s limit (`video.maxBytes` of `GET /instance`).',
      },
    },
  })
  @Throttle(MEDIA_UPLOAD_THROTTLE)
  @Can.Anyone()
  @Post()
  link(
    @Body({ schema: uploadRequestSchema }) input: UploadRequest,
    @CurrentUser() user: User,
  ): Promise<UploadLink> {
    return this.uploads.link(user, input);
  }

  @ApiRoute({
    summary: 'Upload a file to a link',
    description:
      'Where the links of `POST /uploads` point when the server keeps files on its own disk. The link’s signature is what allows it; the body is the file.',
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Uploaded.' },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        BAD_REQUEST: 'The body isn’t as long as its `Content-Length`.',
      },
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN:
          'The link expired or was changed, or the type or length isn’t the one it is for.',
      },
    },
  })
  @Put('file')
  async receive(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.uploads.receive(req, res);
  }
}
