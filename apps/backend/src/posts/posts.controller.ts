import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Authenticate, CurrentUser } from '@nestjs/authentication';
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
import { type PostPage, PostsService, type PostView } from './posts.service.js';

/** People's walls: `:wall` is a name or handle (`olena`, `@olena@domain`), or `me`. */
@Controller('walls')
export class WallsController {
  constructor(private readonly posts: PostsService) {}

  @Authenticate({ optional: true })
  @Can.Anyone()
  @Get(':wall/posts')
  list(
    @Param('wall', { schema: wallParamSchema }) wall: string,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
    @CurrentUser() viewer: User | undefined,
  ): Promise<PostPage> {
    return this.posts.wall(wall, viewer ?? null, page);
  }

  /** The wall's owner decides who may (PostPolicy.writeOnWall); refused is 403 WALL_CLOSED. */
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

  @Authenticate({ optional: true })
  @Can.Anyone()
  @Get(':id')
  get(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @CurrentUser() viewer: User | undefined,
  ): Promise<PostView> {
    return this.posts.get(id, viewer ?? null);
  }

  /** The author only (PostPolicy.edit). */
  @Can.Anyone()
  @Patch(':id')
  update(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @Body({ schema: updatePostSchema }) input: UpdatePostInput,
    @CurrentUser() user: User,
  ): Promise<PostView> {
    return this.posts.update(user, id, input);
  }

  /** The author or the wall's owner (PostPolicy.delete). */
  @Can.Anyone()
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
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

  /** Chronological, newest first: no ranking. */
  @Can.Anyone()
  @Get()
  feed(
    @Query({ schema: pageQuerySchema }) page: PageQuery,
    @CurrentUser() user: User,
  ): Promise<PostPage> {
    return this.posts.feed(user, page);
  }
}
