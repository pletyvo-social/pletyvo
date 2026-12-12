import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { User } from '../users/user.entity.js';
import {
  type CreatePostInput,
  createPostSchema,
  type PageQuery,
  pageQuerySchema,
  postIdParamSchema,
  type UpdatePostInput,
  updatePostSchema,
  wallParamSchema,
} from './post.schemas.js';
import { ApiRoute } from '../openapi/api-route.js';
import {
  type PostPage,
  postPageSchema,
  type PostView,
  postViewSchema,
} from './post.views.js';

const WALL_NOT_FOUND = {
  [HttpStatus.NOT_FOUND]: {
    WALL_NOT_FOUND:
      'No local person or group by that name, or the person shows their wall to signed-in people only.',
  },
};
const POST_NOT_FOUND = {
  POST_NOT_FOUND: 'No such post, it was deleted, or the viewer may not see it.',
};
import { PostsService } from './posts.service.js';

/** People's and groups' walls: `:wall` is a name or handle (`olena`, `@kyiv_cats@domain`), or `me`. */
@Controller('walls')
export class WallsController {
  constructor(private readonly posts: PostsService) {}

  @ApiRoute({
    summary: "A wall's posts",
    description:
      'Newest first. For the next page, pass the `nextCursor` of the last one: pages stay put while new posts arrive.',
    access: 'optional',
    response: { description: 'A page of posts.', schema: postPageSchema },
    errors: WALL_NOT_FOUND,
  })
  @Can.Anyone()
  @Get(':wall/posts')
  list(
    @Param('wall', { schema: wallParamSchema }) wall: string,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
    @CurrentUser() viewer: User | undefined,
  ): Promise<PostPage> {
    return this.posts.wall(wall, viewer ?? null, page);
  }

  @ApiRoute({
    summary: 'Post on a wall',
    description:
      "Plain text; links are made clickable. On a person's wall, who may post is up to its owner (`wallPolicy` in their settings); on a group's, its members or only its admins (`postPolicy`).",
    response: {
      status: HttpStatus.CREATED,
      description: 'The new post.',
      schema: postViewSchema,
    },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        INVALID_MEDIA:
          'One of `mediaIds` is not a `post_image` picture the user uploaded.',
      },
      [HttpStatus.FORBIDDEN]: {
        WALL_CLOSED:
          "The wall's owner doesn't let the user post there, or the group lets only its admins post.",
        NOT_A_MEMBER:
          "The wall is a group's and the user isn't an active member (not joined, asking or invited, or banned).",
      },
      ...WALL_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Post(':wall/posts')
  create(
    @Param('wall', { schema: wallParamSchema }) wall: string,
    @Body({ schema: createPostSchema }) input: CreatePostInput,
    @CurrentUser() user: User,
  ): Promise<PostView> {
    return this.posts.createOnWall(user, wall, input);
  }
}

@Controller('posts')
export class PostsController {
  constructor(private readonly posts: PostsService) {}

  @ApiRoute({
    summary: 'A post',
    access: 'optional',
    response: { description: 'The post.', schema: postViewSchema },
    errors: { [HttpStatus.NOT_FOUND]: POST_NOT_FOUND },
  })
  @Can.Anyone()
  @Get(':id')
  get(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @CurrentUser() viewer: User | undefined,
  ): Promise<PostView> {
    return this.posts.get(id, viewer ?? null);
  }

  @ApiRoute({
    summary: 'Edit a post',
    description: 'The author only. Changes the text; the visibility stays.',
    response: { description: 'The post now.', schema: postViewSchema },
    errors: {
      [HttpStatus.FORBIDDEN]: { FORBIDDEN: "The user isn't the author." },
      [HttpStatus.NOT_FOUND]: POST_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Patch(':id')
  update(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @Body({ schema: updatePostSchema }) input: UpdatePostInput,
    @CurrentUser() user: User,
  ): Promise<PostView> {
    return this.posts.update(user, id, input);
  }

  @ApiRoute({
    summary: 'Delete a post',
    description:
      "The author, the owner of the wall it is on, or the moderators, admins and owners of the wall's group. Its text is erased and its media detached; it is gone for everyone.",
    response: { status: HttpStatus.NO_CONTENT, description: 'Deleted.' },
    errors: {
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN:
          "The user is neither the author, the wall's owner, nor a moderator of the wall's group.",
      },
      [HttpStatus.NOT_FOUND]: POST_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Delete(':id')
  remove(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.posts.remove(user, id);
  }
}

@Controller('feed')
export class FeedController {
  constructor(private readonly posts: PostsService) {}

  @ApiRoute({
    summary: "The signed-in user's feed",
    description:
      "Newest first, no ranking: the user's own wall, all of it, and the walls of their friends and of the groups they're an active member of, without the posts meant to stay on those walls (`wall_only`). Pages like a wall.",
    response: { description: 'A page of posts.', schema: postPageSchema },
  })
  @Can.Anyone()
  @Get()
  list(
    @Query({ schema: pageQuerySchema }) page: PageQuery,
    @CurrentUser() user: User,
  ): Promise<PostPage> {
    return this.posts.feed(user, page);
  }
}
