import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { AlbumsService } from '../albums/albums.service.js';
import type { PostPhotosQuery } from '../albums/album.schemas.js';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { AppException } from '../common/app.exception.js';
import type { Viewer } from '../common/viewer.js';
import { FederatedPosts } from '../federation/federated-posts.service.js';
import {
  remoteImageOf,
  remotePostOf,
  viewerOf,
} from '../groups/group-members-api.service.js';
import { Post } from '../posts/post.entity.js';
import type { PageQuery } from '../posts/post.schemas.js';
import { PostsService } from '../posts/posts.service.js';
import type {
  RemoteAlbum,
  RemoteAlbumList,
  RemotePersonCard,
  RemotePostPhotoPage,
  RemoteWallPostPage,
} from './people-api.views.js';
import { ProfilesService } from './profiles.service.js';

const notFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'PROFILE_NOT_FOUND',
    'errors.profiles.notFound',
  );

/**
 * What a person here shows a person of another Pletyvo server, through
 * their server (PeopleApiController): the same rules, services and
 * per-viewer answers as for a visitor here (ProfilesService, PostsService,
 * with a Viewer of no local account, so a profile for signed-in people
 * only is not found), and a friend's friends-only posts, as their friends
 * here read them; in the shapes of people-api.views.ts. The counts and
 * comments of their posts are the group API's routes
 * (GroupMembersApiService).
 */
@Injectable()
export class PeopleApiService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly albums: AlbumsService,
    private readonly profiles: ProfilesService,
    private readonly posts: PostsService,
    private readonly actors: ActorsService,
    private readonly federatedPosts: FederatedPosts,
  ) {}

  async card(signer: Actor, name: string): Promise<RemotePersonCard> {
    const view = await this.profiles.view(name, viewerOf(signer));
    // Not found, as for anyone the profile is hidden from.
    if (view.banned) throw notFound();
    return {
      username: view.username,
      handle: view.handle,
      uri: view.url,
      displayName: view.displayName,
      summary: view.summary,
      links: view.links,
      location: view.location,
      music: view.music,
      quote: view.quote,
      ...(view.birthDate !== undefined && { birthDate: view.birthDate }),
      appearance: {
        accent: view.appearance.accent,
        coverPattern: view.appearance.coverPattern,
        layout: view.appearance.layout,
        avatar: remoteImageOf(view.appearance.avatar),
        cover: remoteImageOf(view.appearance.cover),
      },
      counts: {
        posts: view.counts.posts,
        groups: view.counts.groups,
        friends: view.counts.friends,
        photos: view.counts.photos,
      },
    };
  }

  /** The posts on their wall the asking person may read, newest first. */
  async wall(
    signer: Actor,
    name: string,
    page: PageQuery,
  ): Promise<RemoteWallPostPage> {
    const viewer = viewerOf(signer);
    const person = await this.person(name, viewer);
    // On a hidden wall, all is for their friends there, as what federation
    // sends those (`visibilityElsewhere()`): never public on their server.
    const hidden = !(await this.profiles.settingsIfVisible(person.id, null));
    const found = await this.posts.wall(person.username!, viewer, page);
    // A share as its Note reads, which their server may have kept already.
    const said = await this.federatedPosts.said(
      found.items.flatMap((view) => (view.share ? [view.id] : [])),
    );
    return {
      // What stays on the wall here never reaches them (whereShownElsewhere).
      items: found.items.flatMap((view) =>
        view.visibility === 'wall_only'
          ? []
          : [
              {
                ...remotePostOf(view, said.get(view.id)),
                visibility: hidden ? 'followers' : view.visibility,
              },
            ],
      ),
      nextCursor: found.nextCursor,
    };
  }

  /** Their albums, and how many pictures their posts have. */
  async albumList(signer: Actor, name: string): Promise<RemoteAlbumList> {
    const list = await this.albums.list(name, viewerOf(signer));
    return {
      items: list.items.map((album) => ({
        id: album.id,
        title: album.title,
        description: album.description,
        cover: remoteImageOf(album.cover),
        photoCount: album.photoCount,
        createdAt: album.createdAt,
        updatedAt: album.updatedAt,
      })),
      fromPosts: { photoCount: list.fromPosts.photoCount },
    };
  }

  /** An album, unless its owner's profile is hidden from the asking person. */
  async album(signer: Actor, id: string): Promise<RemoteAlbum> {
    const view = await this.albums.get(id, viewerOf(signer));
    return {
      id: view.id,
      title: view.title,
      description: view.description,
      cover: remoteImageOf(view.cover),
      photoCount: view.photoCount,
      createdAt: view.createdAt,
      updatedAt: view.updatedAt,
      photos: view.photos.map((photo) => ({
        id: photo.image.id,
        image: remoteImageOf(photo.image)!,
        caption: photo.caption,
        addedAt: photo.addedAt,
      })),
    };
  }

  /** The pictures of their posts the asking person may read. */
  async photos(
    signer: Actor,
    name: string,
    query: PostPhotosQuery,
  ): Promise<RemotePostPhotoPage> {
    const page = await this.albums.postPhotos(name, viewerOf(signer), query);
    const posts = await this.db.getRepository(Post).find({
      select: { id: true, uri: true },
      where: { id: In([...new Set(page.items.map((item) => item.postId))]) },
    });
    const uriOf = new Map(posts.map((post) => [post.id, post.uri]));
    return {
      items: page.items.flatMap((item) => {
        const postUri = uriOf.get(item.postId);
        return postUri
          ? [
              {
                postUri,
                image: remoteImageOf(item.image)!,
                createdAt: item.createdAt,
              },
            ]
          : [];
      }),
      nextCursor: page.nextCursor,
    };
  }

  /** A person here whose profile the viewer may see, and who isn't banned. */
  private async person(name: string, viewer: Viewer): Promise<Actor> {
    const actor = await this.actors.findLocal(name);
    if (
      !actor ||
      actor.type !== 'person' ||
      !(await this.profiles.settingsIfShown(actor.id, viewer))
    )
      throw notFound();
    return actor;
  }
}
