import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { I18nKey } from '@nestjs/i18n';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { type DataSource, Repository } from 'typeorm';
import type { z } from 'zod';
import { Actor } from '../actors/actor.entity.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import type { Viewer } from '../common/viewer.js';
import { BetweenServers, Unreachable } from '../federation/between-servers.js';
import { GroupPeers } from '../federation/group-peers.js';
import { Budget, databaseNow, LATER } from '../federation/relay-budget.js';
import { RemoteActorPicturesJobs } from '../federation/remote-actor-pictures.jobs.js';
import { RemoteActors } from '../federation/remote-actors.js';
import { RemotePictures } from '../federation/remote-pictures.js';
import { RemoteWallPosts } from '../federation/remote-wall-posts.js';
import { FollowsService } from '../follows/follows.service.js';
import type { RemoteImage } from '../groups/group-members-api.views.js';
import { type Address, parseAddress } from '../instance/address.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { MediaService } from '../media/media.service.js';
import type { Post } from '../posts/post.entity.js';
import type { PageQuery } from '../posts/post.schemas.js';
import {
  type RemotePersonCard,
  remotePersonCardSchema,
  remoteWallPostPageSchema,
} from './people-api.views.js';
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

/**
 * What the person's server answers with an error, and how this server says
 * it to its own person (its own words for the same code).
 */
const RELAYED_ERRORS: Record<string, I18nKey> = {
  PROFILE_NOT_FOUND: 'errors.profiles.notFound',
};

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
 */
@Injectable()
export class RemotePeopleService {
  private readonly logger = new Logger(RemotePeopleService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(ProfileAppearance)
    private readonly appearances: Repository<ProfileAppearance>,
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
    if (!(await this.answersForPeople(person))) {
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
   */
  async wall(
    viewer: Viewer | null,
    name: string,
    { cursor, limit }: PageQuery,
  ): Promise<{
    person: Actor;
    posts: Post[];
    nextCursor: string | null;
    unreachable: boolean;
  }> {
    if (!viewer?.id) throw wallNotFound();
    const person = await this.person(viewer, name, wallNotFound);
    const kept = { person, posts: [], nextCursor: null, unreachable: true };
    if (!(await this.answersForPeople(person))) return kept;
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
      const budget = new Budget();
      // As their server gave it: `public`, or `followers` (their friends).
      for (const item of page.items) {
        const post = await this.wallPosts.keep(person, item, budget, asked);
        if (post) posts.push(post);
      }
      return { person, posts, nextCursor: page.nextCursor, unreachable: false };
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
      actor = await this.remoteActors.find(viewer, address.name, address.host);
    } catch (error) {
      if (error instanceof AppException && error.getStatus() === 404)
        throw notFound();
      throw error;
    }
    if (actor.type !== 'person') throw notFound();
    return actor;
  }

  /**
   * Whether the person's server answers for its people (NodeInfo); a
   * silent one is asked all the same (its silence shows then).
   */
  private async answersForPeople(person: Actor): Promise<boolean> {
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
  ): Promise<z.infer<S>> {
    return this.servers.call(
      viewer,
      person,
      '/people-api',
      'GET',
      path,
      schema,
      RELAYED_ERRORS,
    );
  }
}
