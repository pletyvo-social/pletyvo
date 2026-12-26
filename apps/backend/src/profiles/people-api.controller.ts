import {
  Controller,
  Get,
  HttpStatus,
  Param,
  Query,
  Req,
  Res,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  type PostPhotosQuery,
  postPhotosQuerySchema,
} from '../albums/album.schemas.js';
import type { Actor } from '../actors/actor.entity.js';
import { AppException } from '../common/app.exception.js';
import { SignedRequests } from '../federation/signed-requests.js';
import { ApiRoute } from '../openapi/api-route.js';
import { type PageQuery, pageQuerySchema } from '../posts/post.schemas.js';
import { PEOPLE_API_THROTTLE } from '../rate-limit/rate-limit.module.js';
import { PeopleApiService } from './people-api.service.js';
import {
  type RemoteAlbum,
  type RemoteAlbumList,
  remoteAlbumListSchema,
  remoteAlbumSchema,
  type RemotePersonCard,
  remotePersonCardSchema,
  type RemotePostPhotoPage,
  remotePostPhotoPageSchema,
  type RemoteWallPostPage,
  remoteWallPostPageSchema,
} from './people-api.views.js';

const BETWEEN_SERVERS =
  'For other Pletyvo servers, not for the web app (docs/urls.md): the request carries an HTTP Signature by the key of the person who asks, as their server signs it. The person is treated as someone without an account here, as a visitor is, but for a friend, who reads what friends read.';

const SIGNED = {
  [HttpStatus.UNAUTHORIZED]: {
    SIGNATURE_REQUIRED:
      'The request has no valid HTTP Signature by a person of another server, with an address.',
  },
};
const PROFILE_NOT_FOUND = {
  [HttpStatus.NOT_FOUND]: {
    PROFILE_NOT_FOUND:
      'No person here by that name, or their profile is hidden from the person who asks (for people signed in here or friends only, and they are no friend; or banned).',
  },
};

/** A username in a URL; any other string simply isn't found. */
const nameParamSchema = z.string().min(1).max(64).describe('A username.');

/**
 * The API between Pletyvo servers for people here, for people of another
 * server (docs/urls.md, docs/guide/federation.md): their server relays
 * what they ask, signed with their key, and this server answers as the
 * person's. The counts and comments of their posts are the group API's
 * routes (GroupMembersApiController). Outside the client API; nothing in
 * it may be kept by a shared cache.
 */
@Throttle(PEOPLE_API_THROTTLE)
@Controller({ path: 'people-api', version: VERSION_NEUTRAL })
export class PeopleApiController {
  constructor(
    private readonly signed: SignedRequests,
    private readonly api: PeopleApiService,
  ) {}

  @ApiRoute({
    summary: 'A person, for another server',
    description: `${BETWEEN_SERVERS} Their profile as the person who asks may see it.`,
    access: 'public',
    response: { description: 'The person.', schema: remotePersonCardSchema },
    errors: { ...SIGNED, ...PROFILE_NOT_FOUND },
  })
  @Get('people/:name')
  async card(
    @Param('name', { schema: nameParamSchema }) name: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemotePersonCard> {
    return this.api.card(await this.signer(req, res), name);
  }

  @ApiRoute({
    summary: "A person's posts, for another server",
    description: `${BETWEEN_SERVERS} The posts on their wall the person who asks may read: their friends-only ones for their friends too. Never those that stay on the wall here (\`wall_only\`).`,
    access: 'public',
    response: { description: 'A page.', schema: remoteWallPostPageSchema },
    errors: { ...SIGNED, ...PROFILE_NOT_FOUND },
  })
  @Get('people/:name/posts')
  async posts(
    @Param('name', { schema: nameParamSchema }) name: string,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteWallPostPage> {
    return this.api.wall(await this.signer(req, res), name, page);
  }

  @ApiRoute({
    summary: "A person's albums, for another server",
    description: `${BETWEEN_SERVERS} Their photo albums, and how many pictures their posts the person who asks may read have.`,
    access: 'public',
    response: { description: 'The albums.', schema: remoteAlbumListSchema },
    errors: { ...SIGNED, ...PROFILE_NOT_FOUND },
  })
  @Get('people/:name/albums')
  async albums(
    @Param('name', { schema: nameParamSchema }) name: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteAlbumList> {
    return this.api.albumList(await this.signer(req, res), name);
  }

  @ApiRoute({
    summary: 'A photo album, for another server',
    description: `${BETWEEN_SERVERS} The album with its photos, oldest first.`,
    access: 'public',
    response: { description: 'The album.', schema: remoteAlbumSchema },
    errors: {
      ...SIGNED,
      [HttpStatus.NOT_FOUND]: {
        ALBUM_NOT_FOUND:
          "No album by that id, or its owner's profile is hidden from the person who asks.",
      },
    },
  })
  @Get('albums/:id')
  async album(
    @Param('id', { schema: z.uuid() }) id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemoteAlbum> {
    return this.api.album(await this.signer(req, res), id);
  }

  @ApiRoute({
    summary: "The pictures of a person's posts, for another server",
    description: `${BETWEEN_SERVERS} The pictures of the posts on their wall the person who asks may read, a page of posts at a time, newest first. Never those of posts that stay on the wall here (\`wall_only\`).`,
    access: 'public',
    response: { description: 'A page.', schema: remotePostPhotoPageSchema },
    errors: { ...SIGNED, ...PROFILE_NOT_FOUND },
  })
  @Get('people/:name/photos')
  async photos(
    @Param('name', { schema: nameParamSchema }) name: string,
    @Query({ schema: postPhotosQuerySchema }) query: PostPhotosQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RemotePostPhotoPage> {
    return this.api.photos(await this.signer(req, res), name, query);
  }

  /**
   * Who asks: a person of another server whose key signed the request, one
   * with an address (`SignedRequests.person()`); 401 otherwise.
   */
  private async signer(req: Request, res: Response): Promise<Actor> {
    res.setHeader('Cache-Control', 'private, no-store');
    const signer = await this.signed.person(req);
    if (!signer)
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'SIGNATURE_REQUIRED',
        'errors.federation.signatureRequired',
      );
    return signer;
  }
}
