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
import { ApiRoute } from '../openapi/api-route.js';
import { usernameParamSchema } from '../profiles/profile.schemas.js';
import type { User } from '../users/user.entity.js';
import {
  MAX_ALBUM_PHOTOS,
  MAX_ALBUMS,
  MAX_PHOTOS_PER_ADD,
} from './album-options.js';
import {
  type AddPhotosInput,
  addPhotosSchema,
  albumIdParamSchema,
  type CreateAlbumInput,
  createAlbumSchema,
  photoIdParamSchema,
  type PostPhotosQuery,
  postPhotosQuerySchema,
  type UpdateAlbumInput,
  updateAlbumSchema,
  type UpdatePhotoInput,
  updatePhotoSchema,
} from './album.schemas.js';
import {
  type AlbumList,
  albumListSchema,
  type AlbumView,
  albumViewSchema,
  type PostPhotoPage,
  postPhotoPageSchema,
} from './album.views.js';
import { AlbumsService } from './albums.service.js';

const PROFILE_NOT_FOUND = {
  [HttpStatus.NOT_FOUND]: {
    PROFILE_NOT_FOUND:
      'No local person by that name, or their profile is hidden from the user.',
  },
};
const ALBUM_NOT_FOUND = {
  ALBUM_NOT_FOUND:
    'No such album, or its owner’s profile is hidden from the user.',
};
const NOT_OWNER = {
  [HttpStatus.FORBIDDEN]: { FORBIDDEN: 'It’s someone else’s album.' },
};

/** A person's photos: their albums, and the pictures of their own posts. */
@Controller('profiles')
export class ProfilePhotosController {
  constructor(private readonly albums: AlbumsService) {}

  @ApiRoute({
    summary: "A person's photo albums",
    description:
      'For whoever may see the profile. Also counts and previews the pictures of their own posts on their wall that the viewer may read.',
    access: 'optional',
    response: { description: 'The albums.', schema: albumListSchema },
    errors: PROFILE_NOT_FOUND,
  })
  @Can.Anyone()
  @Get(':username/albums')
  list(
    @Param('username', { schema: usernameParamSchema }) username: string,
    @CurrentUser() viewer: User | undefined,
  ): Promise<AlbumList> {
    return this.albums.list(username, viewer ?? null);
  }

  @ApiRoute({
    summary: "The pictures of a person's own posts",
    description:
      'Those on their own wall that the viewer may read, a page of posts at a time, newest first.',
    access: 'optional',
    response: { description: 'A page of photos.', schema: postPhotoPageSchema },
    errors: PROFILE_NOT_FOUND,
  })
  @Can.Anyone()
  @Get(':username/photos')
  postPhotos(
    @Param('username', { schema: usernameParamSchema }) username: string,
    @Query({ schema: postPhotosQuerySchema }) query: PostPhotosQuery,
    @CurrentUser() viewer: User | undefined,
  ): Promise<PostPhotoPage> {
    return this.albums.postPhotos(username, viewer ?? null, query);
  }
}

/** Photo albums: whoever may see the owner's profile sees them; only the owner changes them. */
@Controller('albums')
export class AlbumsController {
  constructor(private readonly albums: AlbumsService) {}

  @ApiRoute({
    summary: 'Make an album',
    description: `Empty at first. Up to ${MAX_ALBUMS} per person.`,
    response: {
      status: HttpStatus.CREATED,
      description: 'The new album.',
      schema: albumViewSchema,
    },
    errors: {
      [HttpStatus.CONFLICT]: {
        TOO_MANY_ALBUMS: `The user already has ${MAX_ALBUMS} albums.`,
      },
    },
  })
  @Can.Anyone()
  @Post()
  create(
    @Body({ schema: createAlbumSchema }) input: CreateAlbumInput,
    @CurrentUser() user: User,
  ): Promise<AlbumView> {
    return this.albums.create(user, input);
  }

  @ApiRoute({
    summary: 'An album and its photos',
    access: 'optional',
    response: { description: 'The album.', schema: albumViewSchema },
    errors: { [HttpStatus.NOT_FOUND]: ALBUM_NOT_FOUND },
  })
  @Can.Anyone()
  @Get(':id')
  get(
    @Param('id', { schema: albumIdParamSchema }) id: string,
    @CurrentUser() viewer: User | undefined,
  ): Promise<AlbumView> {
    return this.albums.get(id, viewer ?? null);
  }

  @ApiRoute({
    summary: 'Change an album',
    description: 'The owner only. Only the fields sent change.',
    response: { description: 'The album now.', schema: albumViewSchema },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        INVALID_MEDIA: '`coverMediaId` is not a photo of this album.',
      },
      ...NOT_OWNER,
      [HttpStatus.NOT_FOUND]: ALBUM_NOT_FOUND,
    },
  })
  @Can.Anyone()
  @Patch(':id')
  update(
    @Param('id', { schema: albumIdParamSchema }) id: string,
    @Body({ schema: updateAlbumSchema }) input: UpdateAlbumInput,
    @CurrentUser() user: User,
  ): Promise<AlbumView> {
    return this.albums.update(user, id, input);
  }

  @ApiRoute({
    summary: 'Delete an album',
    description:
      'The owner only. Its photos are deleted with it: attached nowhere, the media cleanup removes them.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Deleted.' },
    errors: { ...NOT_OWNER, [HttpStatus.NOT_FOUND]: ALBUM_NOT_FOUND },
  })
  @Can.Anyone()
  @Delete(':id')
  remove(
    @Param('id', { schema: albumIdParamSchema }) id: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.albums.delete(user, id);
  }

  @ApiRoute({
    summary: 'Add photos to an album',
    description: `The owner only. Upload each first (\`POST /media\`, kind \`post_image\`); up to ${MAX_PHOTOS_PER_ADD} at a time and ${MAX_ALBUM_PHOTOS} in an album. They go after the album's other photos, in the order sent.`,
    response: { description: 'The album now.', schema: albumViewSchema },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        INVALID_MEDIA:
          'One of `mediaIds` is not a `post_image` the user uploaded, or it is already in a post or an album.',
      },
      ...NOT_OWNER,
      [HttpStatus.NOT_FOUND]: ALBUM_NOT_FOUND,
      [HttpStatus.CONFLICT]: {
        ALBUM_FULL: `The album would have more than ${MAX_ALBUM_PHOTOS} photos.`,
      },
    },
  })
  @Can.Anyone()
  @Post(':id/photos')
  addPhotos(
    @Param('id', { schema: albumIdParamSchema }) id: string,
    @Body({ schema: addPhotosSchema }) input: AddPhotosInput,
    @CurrentUser() user: User,
  ): Promise<AlbumView> {
    return this.albums.addPhotos(user, id, input);
  }

  @ApiRoute({
    summary: "Change a photo's caption",
    description: 'The owner only.',
    response: { description: 'The album now.', schema: albumViewSchema },
    errors: {
      ...NOT_OWNER,
      [HttpStatus.NOT_FOUND]: {
        ...ALBUM_NOT_FOUND,
        PHOTO_NOT_FOUND: 'The photo isn’t in this album.',
      },
    },
  })
  @Can.Anyone()
  @Patch(':id/photos/:photoId')
  updatePhoto(
    @Param('id', { schema: albumIdParamSchema }) id: string,
    @Param('photoId', { schema: photoIdParamSchema }) photoId: string,
    @Body({ schema: updatePhotoSchema }) input: UpdatePhotoInput,
    @CurrentUser() user: User,
  ): Promise<AlbumView> {
    return this.albums.updatePhoto(user, id, photoId, input);
  }

  @ApiRoute({
    summary: 'Delete a photo from an album',
    description:
      'The owner only. Attached nowhere then, the picture is removed by the media cleanup.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Deleted.' },
    errors: {
      ...NOT_OWNER,
      [HttpStatus.NOT_FOUND]: {
        ...ALBUM_NOT_FOUND,
        PHOTO_NOT_FOUND: 'The photo isn’t in this album.',
      },
    },
  })
  @Can.Anyone()
  @Delete(':id/photos/:photoId')
  removePhoto(
    @Param('id', { schema: albumIdParamSchema }) id: string,
    @Param('photoId', { schema: photoIdParamSchema }) photoId: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.albums.removePhoto(user, id, photoId);
  }
}
