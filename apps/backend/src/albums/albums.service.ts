import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import { isUniqueViolation } from '../common/database-errors.js';
import { newId } from '../common/ids.js';
import { updateIfAny } from '../common/update-if-any.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { MediaService } from '../media/media.service.js';
import type { ImageView } from '../media/media.views.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import { RemotePeopleService } from '../profiles/remote-people.service.js';
import type { Viewer } from '../common/viewer.js';
import type { User } from '../users/user.entity.js';
import { MAX_ALBUM_PHOTOS, MAX_ALBUMS } from './album-options.js';
import { AlbumPhoto } from './album-photo.entity.js';
import type {
  AddPhotosInput,
  CreateAlbumInput,
  PostPhotosQuery,
  UpdateAlbumInput,
  UpdatePhotoInput,
} from './album.schemas.js';
import type {
  AlbumList,
  AlbumSummary,
  AlbumView,
  PostPhotoPage,
} from './album.views.js';
import { PhotoAlbum } from './photo-album.entity.js';
import { postPhotos } from './post-photos.js';

/** Photos shown for an album or «from posts» in a list. */
const PREVIEWS = 3;
/** The newest photos shown above the albums: two rows of six. */
const RECENT = 12;

const albumNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'ALBUM_NOT_FOUND',
    'errors.albums.notFound',
  );
const photoNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'PHOTO_NOT_FOUND',
    'errors.albums.photoNotFound',
  );
const forbidden = () =>
  new AppException(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'errors.http.forbidden');
const invalidMedia = () =>
  new AppException(
    HttpStatus.BAD_REQUEST,
    'INVALID_MEDIA',
    'errors.media.invalidMedia',
  );

interface PhotoCount {
  album_id: string;
  count: string;
}
interface PreviewRow {
  album_id: string;
  media_id: string;
}

/**
 * People's photo albums. Whoever may see a profile may see its albums;
 * only the owner changes them. A photo lives in one album: taken out (or
 * with its album deleted) it is attached nowhere, and the media cleanup
 * deletes it within a day or so. Those of people of other servers are
 * kept here as their server lists them, shown only through it
 * (RemotePeopleService), and changed by nobody here: their owner has no
 * account here (`ownAlbum()`).
 */
@Injectable()
export class AlbumsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly actors: ActorsService,
    private readonly profiles: ProfilesService,
    private readonly remotePeople: RemotePeopleService,
    private readonly media: MediaService,
    private readonly urls: InstanceUrls,
    private readonly activity: ActivityLog,
    private readonly clock: Clock,
  ) {}

  /** A person's albums, and the photos of their own posts. */
  async list(username: string, viewer: Viewer | null): Promise<AlbumList> {
    const owner = await this.visiblePerson(username, viewer);
    const albums = await this.db.getRepository(PhotoAlbum).find({
      where: { ownerActorId: owner.id },
      order: { updatedAt: 'DESC', id: 'DESC' },
    });
    const fromPosts = postPhotos(this.db, owner.id, viewer);
    const [summaries, postCount, postRows, albumRows] = await Promise.all([
      this.summaries(albums),
      fromPosts.clone().getCount(),
      fromPosts
        .clone()
        .select('pm.mediaId', 'media_id')
        .addSelect('pm.postId', 'post_id')
        .addSelect('post.createdAt', 'at')
        .orderBy('post.id', 'DESC')
        .addOrderBy('pm.position', 'ASC')
        .limit(RECENT)
        .getRawMany<{ media_id: string; post_id: string; at: Date }>(),
      this.db.query<
        {
          media_id: string;
          album_id: string;
          caption: string | null;
          at: Date;
        }[]
      >(
        `SELECT "photo"."media_id", "photo"."album_id", "photo"."caption", "photo"."added_at" AS "at"
           FROM "album_photos" "photo"
           JOIN "photo_albums" "album" ON "album"."id" = "photo"."album_id"
          WHERE "album"."owner_actor_id" = $1
          ORDER BY "photo"."added_at" DESC, "photo"."media_id" DESC
          LIMIT $2`,
        [owner.id, RECENT],
      ),
    ]);
    const postPreviewRows = postRows.slice(0, PREVIEWS);
    // Newest first; a post's pictures keep their order (the sort is stable).
    const recentRows = [
      ...albumRows.map((row) => ({
        mediaId: row.media_id,
        albumId: row.album_id,
        postId: null,
        caption: row.caption,
        at: new Date(row.at),
      })),
      ...postRows.map((row) => ({
        mediaId: row.media_id,
        albumId: null,
        postId: row.post_id,
        caption: null,
        at: new Date(row.at),
      })),
    ]
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, RECENT);
    const images = await this.media.images([
      ...postPreviewRows.map((row) => row.media_id),
      ...recentRows.map((row) => row.mediaId),
    ]);
    return {
      items: summaries,
      fromPosts: {
        photoCount: postCount,
        previews: present(
          postPreviewRows.map((row) => row.media_id),
          images,
        ),
      },
      recent: recentRows.flatMap(({ mediaId, ...row }) => {
        const image = images.get(mediaId);
        return image ? [{ image, ...row }] : [];
      }),
      canCreate: viewer?.actorId === owner.id,
    };
  }

  /** The pictures of a person's own posts, a page of posts at a time. */
  async postPhotos(
    username: string,
    viewer: Viewer | null,
    { cursor, limit }: PostPhotosQuery,
  ): Promise<PostPhotoPage> {
    const owner = await this.visiblePerson(username, viewer);
    const posts = postPhotos(this.db, owner.id, viewer)
      .select('post.id', 'id')
      .addSelect('MAX(post.createdAt)', 'created_at')
      .groupBy('post.id')
      .orderBy('post.id', 'DESC')
      .limit(limit + 1);
    if (cursor) posts.andWhere('post.id < :cursor', { cursor });
    const rows = await posts.getRawMany<{ id: string; created_at: Date }>();
    const page = rows.slice(0, limit);
    if (page.length === 0) return { items: [], nextCursor: null };
    const media = await postPhotos(this.db, owner.id, viewer)
      .select(['pm.postId', 'pm.mediaId', 'pm.position'])
      .andWhere('post.id IN (:...ids)', { ids: page.map((row) => row.id) })
      .orderBy('pm.postId', 'DESC')
      .addOrderBy('pm.position', 'ASC')
      .getMany();
    const images = await this.media.images(media.map((row) => row.mediaId));
    const createdAt = new Map(page.map((row) => [row.id, row.created_at]));
    return {
      items: media.flatMap((row) => {
        const image = images.get(row.mediaId);
        return image
          ? [
              {
                image,
                postId: row.postId,
                createdAt: new Date(createdAt.get(row.postId) ?? 0),
              },
            ]
          : [];
      }),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }

  /**
   * One album with its photos. One of a person of another server: as
   * their server shows it to the viewer (RemotePeopleService).
   */
  async get(id: string, viewer: Viewer | null): Promise<AlbumView> {
    const album = await this.db.getRepository(PhotoAlbum).findOneBy({ id });
    if (!album) throw albumNotFound();
    if (album.sourceId !== null) return this.remotePeople.album(viewer, album);
    const owner = await this.actors.findById(album.ownerActorId);
    if (!owner || !(await this.profiles.settingsIfShown(owner.id, viewer))) {
      throw albumNotFound();
    }
    return this.view(album, owner, viewer);
  }

  async create(user: User, input: CreateAlbumInput): Promise<AlbumView> {
    const id = newId();
    await this.db.transaction(async (manager) => {
      // One at a time per person, so the limit holds.
      await manager.query('SELECT 1 FROM "actors" WHERE "id" = $1 FOR UPDATE', [
        user.actorId,
      ]);
      const count = await manager.countBy(PhotoAlbum, {
        ownerActorId: user.actorId,
      });
      if (count >= MAX_ALBUMS) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'TOO_MANY_ALBUMS',
          'errors.albums.tooMany',
          { max: MAX_ALBUMS },
        );
      }
      const now = new Date(this.clock.now());
      await manager.insert(PhotoAlbum, {
        id,
        ownerActorId: user.actorId,
        title: input.title,
        description: input.description ?? null,
        coverMediaId: null,
        createdAt: now,
        updatedAt: now,
      });
    });
    this.activity.record('album.created', {
      userId: user.id,
      actorId: user.actorId,
      albumId: id,
    });
    return this.get(id, user);
  }

  async update(
    user: User,
    id: string,
    input: UpdateAlbumInput,
  ): Promise<AlbumView> {
    await this.db.transaction(async (manager) => {
      await this.ownAlbum(manager, user, id);
      if (input.coverMediaId) {
        const inAlbum = await manager.existsBy(AlbumPhoto, {
          albumId: id,
          mediaId: input.coverMediaId,
        });
        if (!inAlbum) throw invalidMedia();
      }
      await updateIfAny(
        manager,
        PhotoAlbum,
        { id },
        {
          title: input.title,
          description: input.description,
          coverMediaId: input.coverMediaId,
          updatedAt: new Date(this.clock.now()),
        },
      );
    });
    this.activity.record('album.updated', {
      userId: user.id,
      actorId: user.actorId,
      albumId: id,
    });
    return this.get(id, user);
  }

  /** Deletes the album; its photos go with it (the media cleanup). */
  async delete(user: User, id: string): Promise<void> {
    await this.db.transaction(async (manager) => {
      await this.ownAlbum(manager, user, id);
      await manager.delete(PhotoAlbum, { id });
    });
    this.activity.record('album.deleted', {
      userId: user.id,
      actorId: user.actorId,
      albumId: id,
    });
  }

  /**
   * Puts uploads into the album, after its other photos. Each must be the
   * user's `post_image` upload that isn't in a post or another album.
   *
   * The claim is exclusive: a post being written with one of the photos
   * (PostsService.createOnWall, which claims them shared) commits first, so
   * the check below sees it; and one that comes later waits for this
   * transaction, then sees the photo in the album.
   */
  async addPhotos(
    user: User,
    id: string,
    { mediaIds }: AddPhotosInput,
  ): Promise<AlbumView> {
    const unique = [...new Set(mediaIds)];
    await this.db.transaction(async (manager) => {
      await this.ownAlbum(manager, user, id);
      await this.media.claim(manager, user.actorId, unique, 'post_image', {
        exclusive: true,
      });
      const inPosts = await manager.query<unknown[]>(
        'SELECT 1 FROM "post_media" WHERE "media_id" = ANY($1) LIMIT 1',
        [unique],
      );
      if (inPosts.length > 0) throw invalidMedia();
      const count = await manager.countBy(AlbumPhoto, { albumId: id });
      if (count + unique.length > MAX_ALBUM_PHOTOS) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'ALBUM_FULL',
          'errors.albums.full',
          { max: MAX_ALBUM_PHOTOS },
        );
      }
      // After the album's last photo, even if the clock reads earlier (the
      // tail of a batch a moment ago, or a clock that stepped back).
      const [{ last }] = await manager.query<{ last: Date | null }[]>(
        'SELECT max("added_at") AS "last" FROM "album_photos" WHERE "album_id" = $1',
        [id],
      );
      const now = Math.max(this.clock.now(), (last?.getTime() ?? 0) + 1);
      try {
        await manager.insert(
          AlbumPhoto,
          // A millisecond apart, so they keep the order they were sent in.
          unique.map((mediaId, index) => ({
            mediaId,
            albumId: id,
            caption: null,
            addedAt: new Date(now + index),
          })),
        );
      } catch (error) {
        // Already in an album, this one or another.
        if (isUniqueViolation(error)) throw invalidMedia();
        throw error;
      }
      await manager.update(
        PhotoAlbum,
        { id },
        { updatedAt: new Date(now + unique.length) },
      );
    });
    this.activity.record('album.photos_added', {
      userId: user.id,
      actorId: user.actorId,
      albumId: id,
    });
    return this.get(id, user);
  }

  async updatePhoto(
    user: User,
    id: string,
    mediaId: string,
    input: UpdatePhotoInput,
  ): Promise<AlbumView> {
    await this.db.transaction(async (manager) => {
      await this.ownAlbum(manager, user, id);
      const { affected } = await manager.update(
        AlbumPhoto,
        { albumId: id, mediaId },
        { caption: input.caption },
      );
      if (!affected) throw photoNotFound();
      await manager.update(
        PhotoAlbum,
        { id },
        { updatedAt: new Date(this.clock.now()) },
      );
    });
    this.activity.record('album.photo_updated', {
      userId: user.id,
      actorId: user.actorId,
      albumId: id,
      mediaId,
    });
    return this.get(id, user);
  }

  /** Takes a photo out of the album; attached nowhere, it is then deleted. */
  async removePhoto(user: User, id: string, mediaId: string): Promise<void> {
    await this.db.transaction(async (manager) => {
      await this.ownAlbum(manager, user, id);
      const { affected } = await manager.delete(AlbumPhoto, {
        albumId: id,
        mediaId,
      });
      if (!affected) throw photoNotFound();
      await manager
        .createQueryBuilder()
        .update(PhotoAlbum)
        .set({
          updatedAt: new Date(this.clock.now()),
          coverMediaId: () =>
            'CASE WHEN "cover_media_id" = :mediaId THEN NULL ELSE "cover_media_id" END',
        })
        .where('id = :id', { id })
        .setParameter('mediaId', mediaId)
        .execute();
    });
    this.activity.record('album.photo_removed', {
      userId: user.id,
      actorId: user.actorId,
      albumId: id,
      mediaId,
    });
  }

  /** A local person whose profile the viewer may see; 404 otherwise. */
  private async visiblePerson(
    username: string,
    viewer: Viewer | null,
  ): Promise<Actor> {
    // `me` is for someone signed in here; one of another server has no `me`.
    const actor =
      username === 'me'
        ? viewer?.id != null
          ? await this.actors.findById(viewer.actorId)
          : null
        : await this.actors.findLocal(username);
    if (!actor || actor.type !== 'person') {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'PROFILE_NOT_FOUND',
        'errors.profiles.notFound',
      );
    }
    await this.profiles.visibleSettings(actor.id, viewer);
    return actor;
  }

  /**
   * Locks the user's album `id` for the change; someone else's is a 403
   * (for one the user may see) or a 404 (always for one of another
   * server: its owner has no profile here).
   */
  private async ownAlbum(
    manager: EntityManager,
    user: User,
    id: string,
  ): Promise<PhotoAlbum> {
    const album = await manager
      .createQueryBuilder(PhotoAlbum, 'album')
      .where('album.id = :id', { id })
      .setLock('pessimistic_write')
      .getOne();
    if (!album) throw albumNotFound();
    if (album.ownerActorId !== user.actorId) {
      const visible = await this.profiles.settingsIfShown(
        album.ownerActorId,
        user,
        manager,
      );
      throw visible ? forbidden() : albumNotFound();
    }
    return album;
  }

  private async summaries(albums: PhotoAlbum[]): Promise<AlbumSummary[]> {
    if (albums.length === 0) return [];
    const ids = albums.map((album) => album.id);
    const [counts, previews] = await Promise.all([
      this.db.query<PhotoCount[]>(
        `SELECT "album_id", count(*) AS "count" FROM "album_photos"
          WHERE "album_id" = ANY($1) GROUP BY "album_id"`,
        [ids],
      ),
      // The newest few of each album.
      this.db.query<PreviewRow[]>(
        `SELECT "album_id", "media_id" FROM (
            SELECT "album_id", "media_id", row_number() OVER (
              PARTITION BY "album_id" ORDER BY "added_at" DESC, "media_id" DESC
            ) AS "n" FROM "album_photos" WHERE "album_id" = ANY($1)
          ) "newest" WHERE "n" <= $2 ORDER BY "n"`,
        [ids, PREVIEWS],
      ),
    ]);
    const images = await this.media.images([
      ...albums.map((album) => album.coverMediaId),
      ...previews.map((row) => row.media_id),
    ]);
    const countOf = new Map(
      counts.map((row) => [row.album_id, Number(row.count)]),
    );
    return albums.map((album) => {
      const newest = previews
        .filter((row) => row.album_id === album.id)
        .map((row) => row.media_id);
      return this.summary(album, countOf.get(album.id) ?? 0, newest, images);
    });
  }

  private summary(
    album: PhotoAlbum,
    photoCount: number,
    newest: string[],
    images: Map<string, ImageView>,
  ): AlbumSummary {
    const order = album.coverMediaId
      ? [
          album.coverMediaId,
          ...newest.filter((id) => id !== album.coverMediaId),
        ]
      : newest;
    const previews = present(order, images).slice(0, PREVIEWS);
    return {
      id: album.id,
      title: album.title,
      description: album.description,
      cover: previews[0] ?? null,
      previews,
      photoCount,
      createdAt: album.createdAt,
      updatedAt: album.updatedAt,
    };
  }

  private async view(
    album: PhotoAlbum,
    owner: Actor,
    viewer: Viewer | null,
  ): Promise<AlbumView> {
    const photos = await this.db.getRepository(AlbumPhoto).find({
      where: { albumId: album.id },
      order: { addedAt: 'ASC', mediaId: 'ASC' },
    });
    const images = await this.media.images([
      album.coverMediaId,
      ...photos.map((photo) => photo.mediaId),
    ]);
    const newest = photos
      .slice(-PREVIEWS)
      .reverse()
      .map((photo) => photo.mediaId);
    const username = owner.username ?? '';
    return {
      ...this.summary(album, photos.length, newest, images),
      owner: {
        username,
        handle: this.urls.handle(username),
        displayName: owner.displayName,
      },
      isOwner: viewer?.actorId === owner.id,
      coverChosen: album.coverMediaId !== null,
      photos: photos.flatMap((photo) => {
        const image = images.get(photo.mediaId);
        return image
          ? [{ image, caption: photo.caption, addedAt: photo.addedAt }]
          : [];
      }),
    };
  }
}

/** The images of these ids that exist, in order. */
function present(ids: string[], images: Map<string, ImageView>): ImageView[] {
  return ids.flatMap((id) => {
    const image = images.get(id);
    return image ? [image] : [];
  });
}
