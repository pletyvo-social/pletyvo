import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiRoute } from '../openapi/api-route.js';
import type { User } from '../users/user.entity.js';
import { PendingPosts } from './pending-posts.service.js';
import {
  type PendingPostInput,
  pendingPostSchema,
  postIdParamSchema,
  wallParamSchema,
} from './post.schemas.js';
import {
  type PendingPostView,
  pendingPostViewSchema,
  pendingPostsViewSchema,
} from './post.views.js';
import { WALL_NOT_FOUND } from './posts.controller.js';

@Controller()
export class PendingPostsController {
  constructor(private readonly pending: PendingPosts) {}

  @ApiRoute({
    summary: 'Post photos and videos on a wall',
    description:
      'For files uploaded with the links of `POST /uploads`, once every upload has finished. The post is published when all of them are checked and converted, which takes seconds for photos and up to a video’s length for videos; until then its author alone sees it (`GET /pending-posts`). When a file can’t be taken nothing is published, and the author gets a `post_failed` notification with the text.',
    response: {
      status: HttpStatus.ACCEPTED,
      description: 'Being processed.',
      schema: pendingPostViewSchema,
    },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        INVALID_MEDIA:
          'One of `uploads` isn’t the user’s, was never finished, or is in another post.',
      },
      [HttpStatus.FORBIDDEN]: {
        WALL_CLOSED:
          "The wall's owner doesn't let the user post there, or the group lets only its admins post.",
        NOT_A_MEMBER:
          "The wall is a group's and the user isn't an active member (not joined, asking or invited, or banned).",
        VIDEOS_NOT_TAKEN:
          'The group is on another server, whose version takes no videos.',
      },
      [HttpStatus.CONFLICT]: {
        TOO_MANY_PENDING_POSTS: 'Ten of the user’s posts are being processed.',
      },
      [HttpStatus.PAYLOAD_TOO_LARGE]: {
        PAYLOAD_TOO_LARGE: 'One of the uploads is over the limit.',
      },
      ...WALL_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Post('walls/:wall/pending-posts')
  create(
    @Param('wall', { schema: wallParamSchema }) wall: string,
    @Body({ schema: pendingPostSchema }) input: PendingPostInput,
    @CurrentUser() user: User,
  ): Promise<PendingPostView> {
    return this.pending.create(user, wall, input);
  }

  @ApiRoute({
    summary: 'The user’s posts still being processed',
    response: {
      description: 'Newest first. One gone from it was published, or failed.',
      schema: pendingPostsViewSchema,
    },
  })
  @Can.Anyone()
  @Get('pending-posts')
  async list(@CurrentUser() user: User): Promise<{ items: PendingPostView[] }> {
    return { items: await this.pending.list(user) };
  }

  @ApiRoute({
    summary: 'Take back a post still being processed',
    response: { status: HttpStatus.NO_CONTENT, description: 'It is gone.' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        POST_NOT_FOUND:
          'No such pending post of the user’s: published already, or failed.',
      },
      [HttpStatus.CONFLICT]: {
        POST_ALREADY_SENT:
          'It is for a group on another server and was sent there, so it may be published already.',
      },
    },
  })
  @Can.Anyone()
  @Delete('pending-posts/:id')
  cancel(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.pending.cancel(user, id);
  }
}
