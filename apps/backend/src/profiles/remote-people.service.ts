import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { I18nKey } from '@nestjs/i18n';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { type DataSource, In, IsNull, Repository } from 'typeorm';
import type { z } from 'zod';
import { Actor } from '../actors/actor.entity.js';
import { AlbumPhoto } from '../albums/album-photo.entity.js';
import {
  MAX_ALBUM_DESCRIPTION_LENGTH,
  MAX_ALBUM_PHOTOS,
  MAX_ALBUM_TITLE_LENGTH,
  MAX_ALBUMS,
  MAX_PHOTO_CAPTION_LENGTH,
} from '../albums/album-options.js';
import type { PostPhotosQuery } from '../albums/album.schemas.js';
import type {
  AlbumList,
  AlbumSummary,
  AlbumView,
  PostPhotoPage,
} from '../albums/album.views.js';
import { PhotoAlbum } from '../albums/photo-album.entity.js';
import { postPhotos } from '../albums/post-photos.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import type { Viewer } from '../common/viewer.js';
import { BetweenServers, Unreachable } from '../federation/between-servers.js';
import { GroupPeers } from '../federation/group-peers.js';
import {
  Budget,
  databaseNow,
  inTurns,
  LATER,
} from '../federation/relay-budget.js';
import { RemoteActorPicturesJobs } from '../federation/remote-actor-pictures.jobs.js';
import { RemoteActors } from '../federation/remote-actors.js';
import { RemotePictures } from '../federation/remote-pictures.js';
import { cutPlainText } from '../federation/remote-text.js';
import { notLater, RemoteWallPosts } from '../federation/remote-wall-posts.js';
import { FollowsService } from '../follows/follows.service.js';
import type { RemoteImage } from '../groups/group-members-api.views.js';
import { type Address, parseAddress } from '../instance/address.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { MediaService } from '../media/media.service.js';
import type { ImageView } from '../media/media.views.js';
import { PostMedia } from '../posts/post-media.entity.js';
import { Post } from '../posts/post.entity.js';
import type { PageQuery } from '../posts/post.schemas.js';
import {
  type RemoteAlbumSummary,
  remoteAlbumListSchema,
  remoteAlbumSchema,
  type RemotePersonCard,
  remotePersonCardSchema,
  type RemotePostPhotoPage,
  remotePostPhotoPageSchema,
  type RemoteWallPostPage,
  remoteWallPostPageSchema,
} from './people-api.views.js';
import { User } from '../users/user.entity.js';
import { ProfileAppearance } from './profile-appearance.entity.js';
import type { ProfileLayout } from './profile-options.js';
import type { ProfileView } from './profile.views.js';

const profileNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'PROFILE_NOT_FOUND',
    'errors.profiles.notFound',
  );

/** As PostsService says it (not imported from there: it imports this). */
const wallNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'WALL_NOT_FOUND',
    'errors.posts.wallNotFound',
  );

const albumNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'ALBUM_NOT_FOUND',
    'errors.albums.notFound',
  );

/**
 * What the person's server answers with an error, and how this server says
 * it to its own person (its own words for the same code).
 */
const RELAYED_ERRORS: Record<string, I18nKey> = {
  PROFILE_NOT_FOUND: 'errors.profiles.notFound',
  ALBUM_NOT_FOUND: 'errors.albums.notFound',
};

/** Pictures of albums fetched at once. */
const PICTURES_AT_ONCE = 4;
/** Photos shown for an album or «from posts» in a list, as for albums here. */
const PREVIEWS = 3;
/** Posts of a wall asked at once, to keep the posts a page of photos names: the most their server gives. */
const WALL_PAGE = 50;
/** Posts of a new friend's wall brought here: a page of the feed. */
const FRIEND_WALL_POSTS = 20;
/** How long bringing them may take, with their pictures. */
const FRIEND_WALL_BUDGET_MS = 60_000;
/** Pages of the wall asked at most for one page of photos. */
const WALL_PAGES = 3;

/** No albums: what a server that doesn't answer for its people shows. */
const NO_ALBUMS: AlbumList = {
  items: [],
  fromPosts: { photoCount: 0, previews: [] },
  recent: [],
  canCreate: false,
};

/** Words of an album there, within the limits of albums here; empty is none. */
const albumText = (text: string | null, max: number): string | null =>
  text ? cutPlainText(text, max) : null;

/** How often a person's document is read again, at most, when their page is opened. */
const DOCUMENT_REFRESH_MS = 24 * 60 * 60_000;

/** What a page shows of someone whose server answers nothing for this viewer: their bio, and what is kept of their wall. */
const LAST_KNOWN_LAYOUT: ProfileLayout = { sections: ['about', 'wall'] };
/** What a page shows of someone whose server doesn't answer for its people. */
const BASICS_LAYOUT: ProfileLayout = { sections: ['about'] };

/**
 * People on other Pletyvo servers, for people here (docs/guide/federation.md):
 * their page and their wall are asked of their server, signed with the
 * viewer's key, through the API between servers (PeopleApiController
 * there), and its answer comes back as the app's own views; their server
 * decides what each viewer sees. This one keeps what its people need: the
 * posts they were shown, kept by uri on the person's wall with the
 * visibility their server gave them (so the rules here show each only to
 * whom their server would: a post for friends to the author's friends
 * here), and a copy of the cover they were shown. Nothing of an answer is
 * kept for another viewer: each view is asked again.
 *
 * While their server is silent, the page shows what their public actor
 * document carries (`unreachable`), and the wall what is kept here. A
 * server that doesn't answer for its people gets no request: their page
 * shows the basics (`elsewhere`).
 *
 * Their albums are kept in the album tables (by their ids there, with
 * copies of their pictures), and shown only as their server lists them for
 * the viewer: while it is silent, 502. Their photos from posts are the
 * pictures of their posts kept here.
 */
@Injectable()
export class RemotePeopleService {
  private readonly logger = new Logger(RemotePeopleService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(ProfileAppearance)
    private readonly appearances: Repository<ProfileAppearance>,
    @InjectRepository(Actor) private readonly actorRows: Repository<Actor>,
    @InjectRepository(PhotoAlbum)
    private readonly albumRows: Repository<PhotoAlbum>,
    @InjectRepository(AlbumPhoto)
    private readonly photoRows: Repository<AlbumPhoto>,
    @InjectRepository(Post) private readonly postRows: Repository<Post>,
    @InjectRepository(PostMedia)
    private readonly postMedia: Repository<PostMedia>,
    private readonly remoteActors: RemoteActors,
    private readonly servers: BetweenServers,
    private readonly remotePictures: RemotePictures,
    private readonly wallPosts: RemoteWallPosts,
    private readonly peers: GroupPeers,
    private readonly jobs: RemoteActorPicturesJobs,
    private readonly follows: FollowsService,
    private readonly media: MediaService,
    private readonly urls: InstanceUrls,
    private readonly clock: Clock,
  ) {}

  /** `name` as the address of someone on another server (`@name@server`); null for anything else. */
  address(name: string): Address | null {
    const address = parseAddress(name);
    return address && address.host !== this.urls.domain.toLowerCase()
      ? address
      : null;
  }

  /**
   * The person's page as their server shows it to `viewer`; what their
   * public document carries while it is silent (`unreachable`), and the
   * basics for a server that doesn't answer for its people (`elsewhere`).
   */
  async view(viewer: Viewer | null, name: string): Promise<ProfileView> {
    if (!viewer?.id) throw profileNotFound();
    const person = await this.person(viewer, name, profileNotFound);
    const [appearance, friendship] = await Promise.all([
      this.appearances.findOneBy({ actorId: person.id }),
      this.follows.friendship(viewer.actorId, person.id),
    ]);
    const shown = {
      person,
      friendship,
      accent: appearance?.accent ?? 'sand',
      coverPattern: appearance?.coverPattern ?? 'weave',
    } as const;
    if (!(await this.mayAnswerForPeople(person))) {
      await this.readAgainLater(person);
      const { avatar } = await this.pictures(appearance?.avatarMediaId, null);
      return this.basicsOf(shown, BASICS_LAYOUT, avatar, null, {
        elsewhere: true,
      });
    }
    let card: RemotePersonCard;
    try {
      card = await this.call(
        viewer,
        person,
        `/people/${this.nameOf(person)}`,
        remotePersonCardSchema,
      );
    } catch (error) {
      if (!(error instanceof Unreachable)) throw error;
      // Their public document's cover only: never one their server showed
      // someone here while the document had none.
      const cover =
        person.imageUrl !== null && person.imageUrl === appearance?.coverSource
          ? appearance.coverMediaId
          : null;
      const pictures = await this.pictures(appearance?.avatarMediaId, cover);
      return this.basicsOf(
        shown,
        LAST_KNOWN_LAYOUT,
        pictures.avatar,
        pictures.cover,
        { unreachable: true },
      );
    }
    await this.readAgainLater(person);
    const cover = await this.keepCover(
      person,
      appearance,
      card.appearance.cover,
      new Budget(),
    );
    const pictures = await this.pictures(appearance?.avatarMediaId, cover);
    const handle = this.handleOf(person);
    return {
      // Their address is their name here: `/u/@name@server`, from what is
      // known of their actor, whatever their server says.
      username: handle,
      handle,
      url: person.uri,
      displayName: card.displayName,
      verified: false,
      summary: card.summary,
      links: card.links,
      location: card.location,
      music: card.music,
      quote: card.quote,
      ...(card.birthDate !== undefined && { birthDate: card.birthDate }),
      appearance: {
        accent: card.appearance.accent,
        coverPattern: card.appearance.coverPattern,
        layout: card.appearance.layout,
        ...pictures,
      },
      counts: { ...card.counts, stickerPacks: 0 },
      isOwner: false,
      banned: false,
      friendship,
      permissions: { post: false },
      createdAt: person.createdAt,
    };
  }

  /**
   * The posts of the person's wall their server shows `viewer`, kept here
   * (in its order); `unreachable` when it is silent, or doesn't answer for
   * its people, for the caller to show what is kept here instead.
   * `incomplete` when some of it (a picture, what a share shares) may
   * still come. `budgetMs`: how long bringing what the page names may take
   * (Budget).
   */
  async wall(
    viewer: Viewer | null,
    name: string,
    { cursor, limit }: PageQuery,
    budgetMs?: number,
  ): Promise<{
    person: Actor;
    posts: Post[];
    nextCursor: string | null;
    unreachable: boolean;
    incomplete: boolean;
  }> {
    if (!viewer?.id) throw wallNotFound();
    const person = await this.person(viewer, name, wallNotFound);
    const kept = {
      person,
      posts: [],
      nextCursor: null,
      unreachable: true,
      incomplete: true,
    };
    if (!(await this.mayAnswerForPeople(person))) return kept;
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set('cursor', cursor);
    try {
      const asked = await databaseNow(this.db);
      const page = await this.call(
        viewer,
        person,
        `/people/${this.nameOf(person)}/posts?${query}`,
        remoteWallPostPageSchema,
      );
      const posts: Post[] = [];
      // For what the page brings, once it is here.
      const budget = new Budget(budgetMs);
      // As their server gave it: `public`, or `followers` (their friends).
      for (const item of page.items) {
        const post = await this.wallPosts.keep(person, item, budget, asked);
        if (post) posts.push(post);
      }
      return {
        person,
        posts,
        nextCursor: page.nextCursor,
        unreachable: false,
        incomplete: budget.incomplete,
      };
    } catch (error) {
      if (error instanceof Unreachable) return kept;
      if (
        error instanceof AppException &&
        error.errorCode === 'PROFILE_NOT_FOUND'
      )
        throw wallNotFound();
      throw error;
    }
  }

  /**
   * Brings here, in the background, the newest posts of the wall of
   * `friendId`, a new friend of `actorId` on another server
   * (FriendWallsJobs), as opening their page would. Whether to try again:
   * their server was silent, or some of it may still come, or it shows no
   * such wall (yet: a person who shows their profile to signed-in people
   * only is found by friends, once it knows of the friendship). Nothing
   * when they are no friends any more, or when that server is blocked.
   */
  async bringWall(actorId: string, friendId: string): Promise<boolean> {
    const [user, friend] = await Promise.all([
      this.db.manager.findOneBy(User, { actorId }),
      this.actorRows.findOneBy({ id: friendId }),
    ]);
    if (
      !user ||
      !friend?.domain ||
      !friend.username ||
      (await this.follows.friendship(actorId, friendId)) !== 'friends' ||
      !(await this.mayAnswerForPeople(friend))
    )
      return false;
    try {
      const { incomplete } = await this.wall(
        user,
        this.handleOf(friend),
        { limit: FRIEND_WALL_POSTS },
        FRIEND_WALL_BUDGET_MS,
      );
      return incomplete;
    } catch (error) {
      if (error instanceof AppException)
        return error.errorCode === 'WALL_NOT_FOUND';
      throw error;
    }
  }

  /**
   * The person's albums as their server lists them for `viewer`, kept here
   * by their ids there (with a copy of each cover, within the request's
   * budget: one not had yet shows none, and is tried again on the next
   * view); those it no longer lists go, with their photos (attached
   * nowhere then, for the media cleanup). Their photos from posts are
   * counted there, and previewed from their posts kept here that the
   * viewer may read. 502 while their server is silent, whatever is kept;
   * none for a server that doesn't answer for its people.
   */
  async albums(viewer: Viewer | null, name: string): Promise<AlbumList> {
    if (!viewer?.id) throw profileNotFound();
    const person = await this.person(viewer, name, profileNotFound);
    if (!(await this.mayAnswerForPeople(person))) return NO_ALBUMS;
    const list = await this.relayed(person, () =>
      this.call(
        viewer,
        person,
        `/people/${this.nameOf(person)}/albums`,
        remoteAlbumListSchema,
      ),
    );
    // Each once (by its id as the database writes it), as many as a
    // person here may have.
    const listed = [
      ...new Map(
        list.items.map((item) => {
          const id = item.id.toLowerCase();
          return [id, { ...item, id }];
        }),
      ).values(),
    ].slice(0, MAX_ALBUMS);
    const rows = await this.keepAlbums(person, listed);
    const budget = new Budget();
    const covers = await inTurns(listed, PICTURES_AT_ONCE, (item) =>
      this.keepAlbumCover(person, rows.get(item.id)!, item, budget),
    );
    const fromPosts = await postPhotos(this.db, person.id, viewer)
      .select('pm.mediaId', 'media_id')
      .orderBy('post.id', 'DESC')
      .addOrderBy('pm.position', 'ASC')
      .limit(PREVIEWS)
      .getRawMany<{ media_id: string }>();
    const images = await this.media.images([
      ...covers,
      ...fromPosts.map((row) => row.media_id),
    ]);
    return {
      items: listed.map((item, n): AlbumSummary => {
        const cover = images.get(covers[n] ?? '') ?? null;
        const row = rows.get(item.id)!;
        return {
          id: row.id,
          title: row.title,
          description: row.description,
          cover,
          previews: cover ? [cover] : [],
          photoCount: item.photoCount,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        };
      }),
      fromPosts: {
        photoCount: list.fromPosts.photoCount,
        previews: present(
          fromPosts.map((row) => row.media_id),
          images,
        ),
      },
      recent: [],
      canCreate: false,
    };
  }

  /**
   * An album of a person of another server kept here (`AlbumsService.get`),
   * as their server shows it to `viewer` now: kept again (its words, and
   * its photos by their pictures' ids there, new ones copied within the
   * request's budget, those not had yet left for the next view, those no
   * longer in it gone, attached nowhere then). 502 while their server is
   * silent, whatever is kept; 404 when it doesn't show it to the viewer.
   */
  async album(viewer: Viewer | null, album: PhotoAlbum): Promise<AlbumView> {
    if (!viewer?.id || album.sourceId === null) throw albumNotFound();
    const owner = await this.actorRows.findOneBy({ id: album.ownerActorId });
    if (!owner || owner.domain === null || owner.username === null)
      throw albumNotFound();
    // Blocked: 403, nothing asked.
    const person = await this.person(
      viewer,
      this.handleOf(owner),
      albumNotFound,
    );
    if (!(await this.mayAnswerForPeople(person))) throw albumNotFound();
    const answer = await this.relayed(person, () =>
      this.call(viewer, person, `/albums/${album.sourceId}`, remoteAlbumSchema),
    );
    const shown = [
      ...new Map(
        answer.photos.map((photo) => {
          const id = photo.id.toLowerCase();
          return [id, { ...photo, id }];
        }),
      ).values(),
    ].slice(0, MAX_ALBUM_PHOTOS);
    const before = await this.photoRows.findBy({ albumId: album.id });
    const kept = new Map(before.map((row) => [row.sourceId, row]));
    // The copy of the cover made for the list is its photo's: not copied again.
    let coverCopy =
      album.coverMediaId !== null &&
      album.coverSource !== null &&
      !before.some((row) => row.mediaId === album.coverMediaId)
        ? album.coverMediaId
        : null;
    const budget = new Budget();
    const copies = await inTurns(
      shown.filter((photo) => !kept.has(photo.id)),
      PICTURES_AT_ONCE,
      async (photo) => {
        if (coverCopy && photo.image.url === album.coverSource) {
          const id = coverCopy;
          coverCopy = null;
          return { photo, media: id };
        }
        const media = await this.remotePictures.copy(
          person,
          photo.image,
          'post_image',
          budget,
        );
        return { photo, media };
      },
    );
    const { row, photos } = await this.db.transaction(async (manager) => {
      // Held until written: a list that drops it meanwhile waits, then
      // deletes it with what this writes.
      const current = await manager.findOne(PhotoAlbum, {
        where: { id: album.id },
        lock: { mode: 'for_no_key_update' },
      });
      if (!current) throw albumNotFound();
      await manager.query(
        `DELETE FROM album_photos
          WHERE album_id = $1 AND NOT (source_id = ANY($2::uuid[]))`,
        [album.id, shown.map((photo) => photo.id)],
      );
      // Captions changed there since.
      for (const photo of shown) {
        const caption = albumText(photo.caption, MAX_PHOTO_CAPTION_LENGTH);
        const row = kept.get(photo.id);
        if (row && row.caption !== caption)
          await manager.update(
            AlbumPhoto,
            { albumId: album.id, sourceId: photo.id },
            { caption },
          );
      }
      const added = copies.flatMap(({ photo, media }) =>
        typeof media === 'string'
          ? [
              {
                mediaId: media,
                albumId: album.id,
                sourceId: photo.id,
                caption: albumText(photo.caption, MAX_PHOTO_CAPTION_LENGTH),
                addedAt: notLater(photo.addedAt)!,
              },
            ]
          : [],
      );
      // One a request at the same time wrote first stays: this copy is
      // then attached nowhere, for the media cleanup.
      if (added.length > 0)
        await manager
          .createQueryBuilder()
          .insert()
          .into(AlbumPhoto)
          .values(added)
          .orIgnore()
          .execute();
      const photos = await manager.findBy(AlbumPhoto, { albumId: album.id });
      const mediaOf = new Map(photos.map((photo) => [photo.sourceId, photo]));
      // Their cover is one of its photos: the copy of that one.
      const coverPhoto = answer.cover
        ? shown.find((photo) => photo.image.url === answer.cover!.url)
        : undefined;
      const coverMedia = coverPhoto
        ? (mediaOf.get(coverPhoto.id)?.mediaId ?? null)
        : null;
      await manager.update(
        PhotoAlbum,
        { id: album.id },
        {
          title: cutPlainText(answer.title, MAX_ALBUM_TITLE_LENGTH),
          description: albumText(
            answer.description,
            MAX_ALBUM_DESCRIPTION_LENGTH,
          ),
          createdAt: notLater(answer.createdAt)!,
          updatedAt: notLater(answer.updatedAt)!,
          // None, or the copy of its photo; while that isn't had yet, the
          // copy kept for it if it is the same picture.
          ...(!answer.cover
            ? { coverMediaId: null, coverSource: null }
            : coverMedia
              ? { coverMediaId: coverMedia, coverSource: answer.cover.url }
              : {}),
        },
      );
      return {
        row: await manager.findOneByOrFail(PhotoAlbum, { id: album.id }),
        // In their order: oldest first.
        photos: shown.flatMap((photo) => {
          const found = mediaOf.get(photo.id);
          return found ? [found] : [];
        }),
      };
    });
    const cover =
      answer.cover && row.coverSource === answer.cover.url
        ? row.coverMediaId
        : null;
    const images = await this.media.images([
      cover,
      ...photos.map((photo) => photo.mediaId),
    ]);
    const shownPhotos = photos.flatMap((photo) => {
      const image = images.get(photo.mediaId);
      return image
        ? [{ image, caption: photo.caption, addedAt: photo.addedAt }]
        : [];
    });
    const coverImage = images.get(cover ?? '') ?? null;
    const newest = shownPhotos
      .slice(-PREVIEWS)
      .reverse()
      .map((photo) => photo.image)
      .filter((image) => image.id !== coverImage?.id);
    const previews = [...(coverImage ? [coverImage] : []), ...newest].slice(
      0,
      PREVIEWS,
    );
    const handle = this.handleOf(person);
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      cover: previews[0] ?? null,
      previews,
      photoCount: answer.photoCount,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      owner: { username: handle, handle, displayName: person.displayName },
      isOwner: false,
      coverChosen: false,
      photos: shownPhotos,
    };
  }

  /**
   * The pictures of the person's own posts their server shows `viewer`, a
   * page of posts at a time: the posts it names kept here as their wall
   * keeps them (`keepNamed()`), and the pictures of those kept here, in
   * its order. 502 while their server is silent; none for a server that
   * doesn't answer for its people.
   */
  async postPhotos(
    viewer: Viewer | null,
    name: string,
    { cursor, limit }: PostPhotosQuery,
  ): Promise<PostPhotoPage> {
    if (!viewer?.id) throw profileNotFound();
    const person = await this.person(viewer, name, profileNotFound);
    if (!(await this.mayAnswerForPeople(person)))
      return { items: [], nextCursor: null };
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set('cursor', cursor);
    const budget = new Budget();
    const page = await this.relayed(person, async () => {
      const asked = await databaseNow(this.db);
      const page = await this.call(
        viewer,
        person,
        `/people/${this.nameOf(person)}/photos?${query}`,
        remotePostPhotoPageSchema,
      );
      await this.keepNamed(viewer, person, page, cursor, asked, budget);
      return page;
    });
    const uris = [...new Set(page.items.map((item) => item.postUri))];
    // Their own, on their own wall.
    const posts =
      uris.length === 0
        ? []
        : await this.postRows.findBy({
            uri: In(uris),
            wallActorId: person.id,
            authorActorId: person.id,
            replyToPostId: IsNull(),
            deletedAt: IsNull(),
          });
    const pictures =
      posts.length === 0
        ? []
        : await this.postMedia.find({
            where: { postId: In(posts.map((post) => post.id)) },
            order: { position: 'ASC' },
          });
    const images = await this.media.images(
      pictures.map((picture) => picture.mediaId),
    );
    const byUri = new Map(posts.map((post) => [post.uri, post]));
    return {
      items: uris.flatMap((uri) => {
        const post = byUri.get(uri);
        if (!post) return [];
        return pictures.flatMap((picture) => {
          const image =
            picture.postId === post.id ? images.get(picture.mediaId) : null;
          return image
            ? [{ image, postId: post.id, createdAt: post.createdAt }]
            : [];
        });
      }),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * Keeps the posts a page of the person's photos names that aren't kept
   * here with their pictures yet, as their wall keeps them
   * (RemoteWallPosts.keep): read from their wall as their server shows it
   * to `viewer`, from the same place (both page by the ids of their posts
   * there, newest first), until each is found or the wall is past them,
   * a few pages at most, within the request's `budget`. A page of the
   * wall that doesn't come in it ends the reading: the page of photos
   * shows what is kept by then.
   */
  private async keepNamed(
    viewer: Viewer,
    person: Actor,
    page: RemotePostPhotoPage,
    cursor: string | undefined,
    asked: Date,
    budget: Budget,
  ): Promise<void> {
    const named = new Set(page.items.map((item) => item.postUri));
    if (named.size === 0) return;
    const pictured = await this.postRows
      .createQueryBuilder('post')
      .select('post.uri', 'uri')
      .where('post.uri IN (:...uris)', { uris: [...named] })
      .andWhere('post.wallActorId = :person', { person: person.id })
      .andWhere('post.authorActorId = :person')
      .andWhere('post.deletedAt IS NULL')
      .andWhere(
        'EXISTS (SELECT 1 FROM "post_media" "pm" WHERE "pm"."post_id" = post.id)',
      )
      .getRawMany<{ uri: string }>();
    for (const { uri } of pictured) named.delete(uri);
    let at = cursor;
    for (let n = 0; n < WALL_PAGES && named.size > 0 && !budget.spent(); n++) {
      const query = new URLSearchParams({ limit: String(WALL_PAGE) });
      if (at) query.set('cursor', at);
      let wall: RemoteWallPostPage;
      try {
        wall = await this.call(
          viewer,
          person,
          `/people/${this.nameOf(person)}/posts?${query}`,
          remoteWallPostPageSchema,
          budget.left(),
        );
      } catch (error) {
        if (error instanceof Unreachable) return;
        throw error;
      }
      for (const item of wall.items) {
        if (named.delete(item.uri))
          await this.wallPosts.keep(person, item, budget, asked);
      }
      // Ended, or past the last post of the page of photos.
      if (
        !wall.nextCursor ||
        (page.nextCursor !== null &&
          wall.nextCursor.toLowerCase() <= page.nextCursor.toLowerCase())
      )
        return;
      at = wall.nextCursor;
    }
  }

  /**
   * Keeps the albums their server lists, by their ids there: their words
   * as it says them now (within the limits of albums here), the rest
   * deleted. Each one's row here, by its id there.
   */
  private async keepAlbums(
    person: Actor,
    listed: RemoteAlbumSummary[],
  ): Promise<Map<string, PhotoAlbum>> {
    return this.db.transaction(async (manager) => {
      // Those it no longer lists go first: their photos with them.
      await manager.query(
        `DELETE FROM photo_albums
          WHERE owner_actor_id = $1 AND source_id IS NOT NULL
            AND NOT (source_id = ANY($2::uuid[]))`,
        [person.id, listed.map((item) => item.id)],
      );
      if (listed.length > 0)
        await manager
          .createQueryBuilder()
          .insert()
          .into(PhotoAlbum)
          .values(
            listed.map((item) => ({
              ownerActorId: person.id,
              sourceId: item.id,
              title: cutPlainText(item.title, MAX_ALBUM_TITLE_LENGTH),
              description: albumText(
                item.description,
                MAX_ALBUM_DESCRIPTION_LENGTH,
              ),
              createdAt: notLater(item.createdAt)!,
              updatedAt: notLater(item.updatedAt)!,
            })),
          )
          .orUpdate(
            ['title', 'description', 'created_at', 'updated_at'],
            ['owner_actor_id', 'source_id'],
          )
          .execute();
      const rows = await manager.findBy(PhotoAlbum, {
        ownerActorId: person.id,
        sourceId: In(listed.map((item) => item.id)),
      });
      return new Map(rows.map((row) => [row.sourceId!, row]));
    });
  }

  /**
   * Keeps the copy of an album's cover as their server shows it, copied
   * again only when it changed there, within `budget`; none when it shows
   * none. The copy's id, or null (none, or not had yet: tried again on
   * the next view).
   */
  private async keepAlbumCover(
    person: Actor,
    row: PhotoAlbum,
    { cover }: RemoteAlbumSummary,
    budget: Budget,
  ): Promise<string | null> {
    if (cover && row.coverSource === cover.url && row.coverMediaId)
      return row.coverMediaId;
    const copied = cover
      ? await this.remotePictures.copy(person, cover, 'post_image', budget)
      : null;
    if (copied === LATER) return null;
    if (copied === null && !row.coverMediaId && !row.coverSource) return null;
    // A copy no longer its cover is attached nowhere, for the media cleanup.
    await this.albumRows.update(
      { id: row.id },
      {
        coverMediaId: copied,
        coverSource: copied === null ? null : cover!.url,
        // As their server says it, not when its copy changed here.
        updatedAt: row.updatedAt,
      },
    );
    return copied;
  }

  /**
   * `work`, asked of the person's server: its silence (Unreachable) as
   * 502 REMOTE_SERVER_UNREACHABLE.
   */
  private async relayed<T>(person: Actor, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Unreachable)
        throw new AppException(
          HttpStatus.BAD_GATEWAY,
          'REMOTE_SERVER_UNREACHABLE',
          'errors.profiles.remoteUnreachable',
          { server: person.domain },
        );
      throw error;
    }
  }

  /**
   * The person `name` names: known here, or looked up on their server
   * (RemoteActors.find: 403 for a blocked server, nothing asked; 502 for a
   * silent one with nobody known); `notFound` for anyone else.
   */
  private async person(
    viewer: Viewer,
    name: string,
    notFound: () => AppException,
  ): Promise<Actor> {
    const address = this.address(name);
    if (!address) throw notFound();
    let actor: Actor;
    try {
      actor = await this.remoteActors.find(viewer, address.name, address.host, {
        type: 'person',
      });
    } catch (error) {
      if (error instanceof AppException && error.getStatus() === 404)
        throw notFound();
      throw error;
    }
    if (actor.type !== 'person') throw notFound();
    return actor;
  }

  /**
   * Whether the person's server may answer for its people (NodeInfo):
   * one that says so, and a silent one, which is asked all the same (its
   * silence shows then); not one that says no.
   */
  private async mayAnswerForPeople(person: Actor): Promise<boolean> {
    const status = await this.peers.status(
      new URL(person.uri).host,
      'profiles',
    );
    return status !== 'no';
  }

  /**
   * Queues a read of the person's document when the last one is a day old
   * or more, so their name, bio and avatar here follow their server's.
   * Never fails the page.
   */
  private async readAgainLater(person: Actor): Promise<void> {
    const read = person.documentReadAt?.getTime() ?? 0;
    if (this.clock.now() - read < DOCUMENT_REFRESH_MS) return;
    await this.jobs.document(person.id).catch((error: unknown) => {
      this.logger.error(
        `Queueing a read of ${person.id} failed`,
        error instanceof Error ? error.stack : String(error),
      );
    });
  }

  /**
   * Keeps the copy of the cover their server shows, copied again only when
   * it moved there, within `budget`; none when it shows none. The copy's
   * id, or null (none, or not had yet: tried again on the next view).
   */
  private async keepCover(
    person: Actor,
    before: ProfileAppearance | null,
    cover: RemoteImage | null,
    budget: Budget,
  ): Promise<string | null> {
    if (!cover) {
      if (before?.coverMediaId || before?.coverSource)
        await this.appearances.update(
          { actorId: person.id },
          { coverMediaId: null, coverSource: null },
        );
      return null;
    }
    if (before?.coverSource === cover.url) return before.coverMediaId;
    const copied = await this.remotePictures.copy(
      person,
      cover,
      'cover',
      budget,
    );
    if (copied === LATER) return null;
    if (copied === null) {
      if (before?.coverMediaId || before?.coverSource)
        await this.appearances.update(
          { actorId: person.id },
          { coverMediaId: null, coverSource: null },
        );
      return null;
    }
    // Their first copy makes their row, with its defaults.
    await this.appearances.upsert(
      { actorId: person.id, coverMediaId: copied, coverSource: cover.url },
      ['actorId'],
    );
    return copied;
  }

  /** The copies of an avatar and a cover, as the app shows pictures. */
  private async pictures(
    avatarId: string | null | undefined,
    coverId: string | null,
  ) {
    const images = await this.media.images([avatarId ?? null, coverId]);
    return {
      avatar: images.get(avatarId ?? '') ?? null,
      cover: images.get(coverId ?? '') ?? null,
    };
  }

  /**
   * A page of what is known here of the person: their name and bio as
   * their public document says them, their avatar's copy, and the cover
   * given; no counts and no other fields.
   */
  private basicsOf(
    {
      person,
      friendship,
      accent,
      coverPattern,
    }: {
      person: Actor;
      friendship: ProfileView['friendship'];
      accent: ProfileView['appearance']['accent'];
      coverPattern: ProfileView['appearance']['coverPattern'];
    },
    layout: ProfileLayout,
    avatar: ProfileView['appearance']['avatar'],
    cover: ProfileView['appearance']['cover'],
    flag: { unreachable: true } | { elsewhere: true },
  ): ProfileView {
    const handle = this.handleOf(person);
    return {
      username: handle,
      handle,
      url: person.uri,
      displayName: person.displayName,
      verified: false,
      summary: person.summary,
      links: [],
      location: null,
      music: null,
      quote: null,
      appearance: { accent, coverPattern, layout, avatar, cover },
      counts: { posts: 0, groups: 0, friends: 0, stickerPacks: 0, photos: 0 },
      isOwner: false,
      banned: false,
      friendship,
      permissions: { post: false },
      createdAt: person.createdAt,
      ...flag,
    };
  }

  private handleOf(person: Actor): string {
    return `@${person.username}@${person.domain}`;
  }

  /** Their name in a path of their server's API. */
  private nameOf(person: Actor): string {
    return encodeURIComponent(person.username!);
  }

  /**
   * A signed request of the people API there, in `viewer`'s name
   * (BetweenServers.call): its errors come back as this server's for the
   * same code (RELAYED_ERRORS); silence, a failure there or an answer that
   * isn't what the schema says, as Unreachable.
   */
  private call<S extends z.ZodType>(
    viewer: Viewer,
    person: Actor,
    path: string,
    schema: S,
    timeoutMs?: number,
  ): Promise<z.infer<S>> {
    return this.servers.call(
      viewer,
      person,
      '/people-api',
      'GET',
      path,
      schema,
      RELAYED_ERRORS,
      undefined,
      timeoutMs,
    );
  }
}

/** The images of these ids that exist, in order. */
function present(ids: string[], images: Map<string, ImageView>): ImageView[] {
  return ids.flatMap((id) => {
    const image = images.get(id);
    return image ? [image] : [];
  });
}
