import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { User } from '../users/user.entity.js';
import {
  type CreateCommentInput,
  createCommentSchema,
  type CreatePostInput,
  createPostSchema,
  type PageQuery,
  pageQuerySchema,
  postIdParamSchema,
  type ReactInput,
  reactSchema,
  type SharePostInput,
  sharePostSchema,
  type UpdatePostInput,
  updatePostSchema,
  wallParamSchema,
} from './post.schemas.js';
import { SERVER_BLOCKED } from '../federation/remote-actors.js';
import { ApiRoute } from '../openapi/api-route.js';
import { ThrottleAddress } from '../rate-limit/rate-limit.module.js';
import {
  type CommentPage,
  commentPageSchema,
  type CommentView,
  commentViewSchema,
  type LikesView,
  likesViewSchema,
  type ReactionsView,
  reactionsViewSchema,
  type ReactorPage,
  reactorPageSchema,
  type PostPage,
  postPageSchema,
  type PostView,
  postViewSchema,
} from './post.views.js';

export const WALL_NOT_FOUND = {
  [HttpStatus.NOT_FOUND]: {
    WALL_NOT_FOUND:
      'No local person or group by that name, or the person shows their wall to signed-in people or friends only, and the viewer is not one.',
    GROUP_NOT_FOUND:
      'A group of another Pletyvo server (`@slug@server`) that is no group, or whose server takes no group members.',
  },
  [HttpStatus.BAD_GATEWAY]: {
    SERVER_UNREACHABLE:
      "The server of a group of another Pletyvo server didn't answer, and the group isn't known here (one known shows what is kept here instead).",
  },
};
const POST_NOT_FOUND = {
  POST_NOT_FOUND: 'No such post, it was deleted, or the viewer may not see it.',
};
/** What a post of a group of another Pletyvo server may answer: its server's silence. */
const ELSEWHERE = {
  [HttpStatus.BAD_GATEWAY]: {
    REMOTE_SERVER_UNREACHABLE:
      "On the wall of a group of another Pletyvo server, whose server didn't answer.",
  },
};
import { PostsService } from './posts.service.js';

const CANNOT_POST_AS = {
  CANNOT_POST_AS:
    "`as` is neither the user, nor a live persona of theirs in this wall's group, nor the group they moderate; or the wall is no group's.",
};
const NOT_PINNABLE = {
  NOT_PINNABLE:
    "Only a post written as the group is pinned, by the group's moderators and up.",
};

/** People's and groups' walls: `:wall` is a name or handle (`olena`, `@kyiv_cats@domain`), or `me`. */
@Controller('walls')
export class WallsController {
  constructor(private readonly posts: PostsService) {}

  @ApiRoute({
    summary: "A wall's posts",
    description:
      "Newest first. For the next page, pass the `nextCursor` of the last one: pages stay put while new posts arrive. The wall of a group or a person of another Pletyvo server (`@name@server`), for people signed in here: the posts their server shows the user, asked there in the user's name; while it is silent (or, for a person, doesn't answer for its people), the posts kept here that the user may read.",
    access: 'optional',
    response: { description: 'A page of posts.', schema: postPageSchema },
    errors: {
      [HttpStatus.FORBIDDEN]: SERVER_BLOCKED,
      [HttpStatus.NOT_FOUND]: {
        ...WALL_NOT_FOUND[HttpStatus.NOT_FOUND],
        WALL_NOT_FOUND:
          "No local person or group by that name, or the person shows their wall to signed-in people or friends only, and the viewer is not one. For an address of another server: not signed in, nobody there by that name, or their server hides the person's profile from the user.",
      },
      [HttpStatus.BAD_GATEWAY]: {
        SERVER_UNREACHABLE:
          "The server of an address of another server didn't answer, and nobody by that address is known here (one known shows what is kept here instead).",
      },
    },
  })
  @Can.Anyone()
  @ThrottleAddress({ param: 'wall' })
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
          'One of `mediaIds` is not a `post_image` picture the user uploaded, or it is in an album.',
        NOT_PINNABLE: '`pinned` without `as` being the group.',
      },
      [HttpStatus.FORBIDDEN]: {
        WALL_CLOSED:
          "The wall's owner doesn't let the user post there, or the group lets only its admins post.",
        NOT_A_MEMBER:
          "The wall is a group's and the user isn't an active member (not joined, asking or invited, or banned).",
        ...CANNOT_POST_AS,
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
    errors: { [HttpStatus.NOT_FOUND]: POST_NOT_FOUND, ...ELSEWHERE },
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
    summary: "A post's comments",
    description:
      'Newest first, so the latest come in the first page; pages like a wall. Whoever may read the post may read its comments.',
    access: 'optional',
    response: { description: 'A page of comments.', schema: commentPageSchema },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        POST_NOT_FOUND: `${POST_NOT_FOUND.POST_NOT_FOUND} Or it is a comment: comments have none.`,
      },
      ...ELSEWHERE,
    },
  })
  @Can.Anyone()
  @Get(':id/comments')
  comments(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
    @CurrentUser() viewer: User | undefined,
  ): Promise<CommentPage> {
    return this.posts.comments(id, viewer ?? null, page);
  }

  @ApiRoute({
    summary: 'Comment on a post',
    description:
      "Plain text, up to 2000 characters, links made clickable, and up to 10 pictures; one of the two at least. On a person's wall, anyone signed in who may read the post; on a group's, its active members. The comment has the post's visibility. Edit (its text) and delete it as a post (`/posts/{id}`).",
    response: {
      status: HttpStatus.CREATED,
      description: 'The new comment.',
      schema: commentViewSchema,
    },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        INVALID_MEDIA:
          'One of `mediaIds` is not a `post_image` picture the user uploaded, or it is in an album.',
        CONTENT_REQUIRED:
          'On the wall of a group of another Pletyvo server: words only, no pictures or `as` (for now).',
      },
      [HttpStatus.FORBIDDEN]: {
        NOT_A_MEMBER:
          "The post is on a group's wall and the user isn't an active member (there, for a group of another server).",
        ...CANNOT_POST_AS,
      },
      [HttpStatus.NOT_FOUND]: {
        POST_NOT_FOUND: `${POST_NOT_FOUND.POST_NOT_FOUND} Or it is a comment: comments take none.`,
      },
      ...ELSEWHERE,
    },
  })
  @Can.Anyone()
  @Post(':id/comments')
  comment(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @Body({ schema: createCommentSchema }) input: CreateCommentInput,
    @CurrentUser() user: User,
  ): Promise<CommentView> {
    return this.posts.createComment(user, id, input);
  }

  @ApiRoute({
    summary: 'Like a post or a comment',
    description:
      'Whoever signed in may read it. Liking it again changes nothing. A comment is liked here too.',
    response: { description: 'Its likes now.', schema: likesViewSchema },
    errors: { [HttpStatus.NOT_FOUND]: POST_NOT_FOUND, ...ELSEWHERE },
  })
  @Can.Anyone()
  @Put(':id/like')
  like(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<LikesView> {
    return this.posts.like(user, id);
  }

  @ApiRoute({
    summary: 'Take a like back',
    description:
      'Not liking it already changes nothing. The like is taken back even from a post or comment the user may no longer read; that is still answered 404, without its likes.',
    response: { description: 'Its likes now.', schema: likesViewSchema },
    errors: { [HttpStatus.NOT_FOUND]: POST_NOT_FOUND, ...ELSEWHERE },
  })
  @Can.Anyone()
  @Delete(':id/like')
  unlike(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<LikesView> {
    return this.posts.unlike(user, id);
  }

  @ApiRoute({
    summary: 'React to a comment',
    description:
      'One emoji, from whoever signed in may read the comment. One reaction a person: another emoji replaces theirs, the same one again changes nothing. Only comments take reactions. On the wall of a group of another Pletyvo server, none yet.',
    response: {
      description: 'Its reactions now.',
      schema: reactionsViewSchema,
    },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        REACTION_ONLY_ON_COMMENTS: 'It is a post, not a comment.',
        REACTION_NOT_HERE:
          'The comment is on the wall of a group of another Pletyvo server.',
      },
      [HttpStatus.NOT_FOUND]: POST_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Put(':id/reaction')
  react(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @Body({ schema: reactSchema }) input: ReactInput,
    @CurrentUser() user: User,
  ): Promise<ReactionsView> {
    return this.posts.react(user, id, input.emoji);
  }

  @ApiRoute({
    summary: 'Take a reaction back',
    description:
      'Not reacting already changes nothing. The reaction is taken back even from a comment the user may no longer read; that is still answered 404, without its reactions.',
    response: {
      description: 'Its reactions now.',
      schema: reactionsViewSchema,
    },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        REACTION_ONLY_ON_COMMENTS: 'It is a post, not a comment.',
      },
      [HttpStatus.NOT_FOUND]: POST_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Delete(':id/reaction')
  unreact(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<ReactionsView> {
    return this.posts.unreact(user, id);
  }

  @ApiRoute({
    summary: 'Who reacted to a comment',
    description:
      'Each person with their emoji, the newest first, in pages. Whoever may read the comment. A post has none.',
    access: 'optional',
    response: {
      description: 'A page of who reacted.',
      schema: reactorPageSchema,
    },
    errors: { [HttpStatus.NOT_FOUND]: POST_NOT_FOUND },
  })
  @Can.Anyone()
  @Get(':id/reactions')
  reactions(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
    @CurrentUser() viewer: User | undefined,
  ): Promise<ReactorPage> {
    return this.posts.reactors(viewer ?? null, id, page);
  }

  @ApiRoute({
    summary: 'Pin a post to the top of its group',
    description:
      "A post written as the group, by its moderators and up. It leads the first page of the group's wall, and replaces the one pinned before.",
    response: { description: 'The post, pinned.', schema: postViewSchema },
    errors: {
      [HttpStatus.FORBIDDEN]: NOT_PINNABLE,
      [HttpStatus.NOT_FOUND]: POST_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Put(':id/pin')
  pin(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<PostView> {
    return this.posts.pin(user, id, true);
  }

  @ApiRoute({
    summary: 'Unpin a post',
    description:
      'The same people as pin it. A post not pinned stays so, and is answered as it is.',
    response: { description: 'The post, not pinned.', schema: postViewSchema },
    errors: {
      [HttpStatus.FORBIDDEN]: NOT_PINNABLE,
      [HttpStatus.NOT_FOUND]: POST_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Delete(':id/pin')
  unpin(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<PostView> {
    return this.posts.pin(user, id, false);
  }

  @ApiRoute({
    summary: 'Share a post on your wall',
    description:
      'A new post on the user’s own wall that shows the shared one under their words, or with none. Only a public post can be shared; sharing a share shares what it shares. Other servers get it as a quote.',
    response: {
      status: HttpStatus.CREATED,
      description: 'The new post.',
      schema: postViewSchema,
    },
    errors: {
      [HttpStatus.FORBIDDEN]: {
        NOT_SHAREABLE:
          'The post is not public, or it is a comment, or it is a share of a post that is gone or that the user may not read.',
        WALL_CLOSED: 'The user closed their own wall to new posts.',
      },
      [HttpStatus.NOT_FOUND]: POST_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Post(':id/shares')
  share(
    @Param('id', { schema: postIdParamSchema }) id: string,
    @Body({ schema: sharePostSchema }) input: SharePostInput,
    @CurrentUser() user: User,
  ): Promise<PostView> {
    return this.posts.share(user, id, input);
  }

  @ApiRoute({
    summary: 'Edit a post',
    description:
      'The author only. Changes the text; the visibility stays. A comment is edited here too. A share’s text may be cleared.',
    response: { description: 'The post now.', schema: postViewSchema },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        COMMENT_TOO_LONG:
          'It is a comment, and the text is over 2000 characters.',
        CONTENT_REQUIRED:
          'The text is empty, and it is neither a share nor has pictures.',
      },
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN:
          "The user isn't the author, or it is on a group of another server (kept as that server shows it).",
      },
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
      "The author, the owner of the wall it is on, or the moderators, admins and owners of the wall's group. Its text is erased and its media detached; it is gone for everyone, and so are its comments. A comment is deleted here too.",
    response: { status: HttpStatus.NO_CONTENT, description: 'Deleted.' },
    errors: {
      [HttpStatus.FORBIDDEN]: {
        FORBIDDEN:
          "The user is neither the author, the wall's owner, nor a moderator of the wall's group.",
      },
      [HttpStatus.NOT_FOUND]: POST_NOT_FOUND,
      ...ELSEWHERE,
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
      "Newest first, no ranking: the user's own wall, all of it, and the walls of their friends and of the groups they're an active member of, without the posts meant to stay on those walls (`wall_only`). From a friend's wall, `followers` posts come when the friend wrote them there, or the user did. Pages like a wall.",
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
