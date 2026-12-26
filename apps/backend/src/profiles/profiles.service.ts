import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthorizationService } from '@nestjs/authorization';
import { Outbox } from '@nestjs/outbox';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  type EntityManager,
  In,
  IsNull,
  Not,
  Repository,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { Persona } from '../personas/persona.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { StickerPack } from '../stickers/sticker.entity.js';
import { AlbumPhoto } from '../albums/album-photo.entity.js';
import { postPhotos } from '../albums/post-photos.js';
import { ActivityLog } from '../common/activity-log.js';
import { FollowsService } from '../follows/follows.service.js';
import { AppException } from '../common/app.exception.js';
import { updateIfAny } from '../common/update-if-any.js';
import { actorUpdated } from '../federation/federation-outbox.js';
import { GroupMember } from '../groups/group-member.entity.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { MediaService } from '../media/media.service.js';
import {
  whereShownElsewhere,
  whereTopLevel,
  whereVisible,
} from '../posts/post-visibility.js';
import { Post } from '../posts/post.entity.js';
import type { Viewer } from '../common/viewer.js';
import { User } from '../users/user.entity.js';
import { ProfileAppearance } from './profile-appearance.entity.js';
import { canPostOnWall } from './profile-options.js';
import { ProfileSettings } from './profile-settings.entity.js';
import { Profile } from './profile.entity.js';
import { ProfilePolicy } from './profile.policy.js';
import type {
  ActorSummary,
  ProfileSettingsView,
  ProfileView,
} from './profile.views.js';
import type {
  UpdateProfileInput,
  UpdateSettingsInput,
} from './profile.schemas.js';

const notFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'PROFILE_NOT_FOUND',
    'errors.profiles.notFound',
  );

/**
 * Whether the actor is a persona in a group on another Pletyvo server: a
 * Person to other servers, told by its address there (InstanceUrls).
 */
const isPersonaElsewhere = (actor: Actor): boolean =>
  actor.domain !== null &&
  actor.type === 'person' &&
  new URL(actor.uri).pathname.startsWith('/personas/p_');

@Injectable()
export class ProfilesService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(Profile) private readonly profiles: Repository<Profile>,
    @InjectRepository(ProfileAppearance)
    private readonly appearances: Repository<ProfileAppearance>,
    @InjectRepository(ProfileSettings)
    private readonly settingsRows: Repository<ProfileSettings>,
    private readonly actors: ActorsService,
    private readonly urls: InstanceUrls,
    private readonly authorization: AuthorizationService,
    private readonly activity: ActivityLog,
    private readonly media: MediaService,
    private readonly follows: FollowsService,
    private readonly outbox: Outbox<EntityManager>,
  ) {}

  /** The default rows for a new local person, in the registration's transaction. */
  async createDefaults(actorId: string, manager: EntityManager): Promise<void> {
    await manager.insert(Profile, { actorId });
    await manager.insert(ProfileAppearance, { actorId });
    await manager.insert(ProfileSettings, { actorId });
  }

  /**
   * A local person's profile for `viewer` (null: not signed in; one without
   * an account here: a person of another server, who sees what a visitor
   * sees, unless they are a friend). A profile the viewer may not see is a
   * 404, like one that doesn't exist; one for friends only shows the others
   * signed in here whose it is (`friendsOnlyView()`).
   */
  async view(username: string, viewer: Viewer | null): Promise<ProfileView> {
    const actor = await this.actors.findLocal(username);
    if (!actor || actor.type !== 'person') throw notFound();
    // A ban replaces the whole profile with a notice, for everyone who may
    // see the profile: to the others it stays a 404, ban or not.
    const [settings, met, banned] = await Promise.all([
      this.settingsIfVisible(actor.id, viewer),
      this.mayMeet(actor.id, viewer),
      this.bannedAmong([actor.id]),
    ]);
    if (!met) throw notFound();
    if (banned.size > 0) return this.bannedView(actor);
    if (!settings) return this.friendsOnlyView(actor, viewer);
    return this.viewOf(actor, viewer, settings);
  }

  /** The settings of `actorId`'s profile, if the viewer may see it; a 404 otherwise. */
  async visibleSettings(
    actorId: string,
    viewer: Viewer | null,
  ): Promise<ProfileSettings> {
    const settings = await this.settingsIfShown(actorId, viewer);
    if (!settings) throw notFound();
    return settings;
  }

  /**
   * `settingsIfVisible`, and null for a banned person: what shows their
   * wall, albums, photos and friends. Federation keeps `settingsIfVisible`:
   * a ban isn't told to other servers.
   */
  async settingsIfShown(
    actorId: string,
    viewer: Viewer | null,
    manager?: EntityManager,
  ): Promise<ProfileSettings | null> {
    const [settings, banned] = await Promise.all([
      this.settingsIfVisible(actorId, viewer, manager),
      this.bannedAmong([actorId], manager),
    ]);
    return banned.size > 0 ? null : settings;
  }

  /**
   * The settings of `actorId`'s profile and wall, if the viewer may see them;
   * null otherwise (or when it isn't a local person). Inside a transaction,
   * pass its `manager`: the read then uses the transaction's connection
   * rather than waiting for a second one from the pool.
   */
  async settingsIfVisible(
    actorId: string,
    viewer: Viewer | null,
    manager?: EntityManager,
  ): Promise<ProfileSettings | null> {
    const rows = manager?.getRepository(ProfileSettings) ?? this.settingsRows;
    const settings = await rows.findOneBy({ actorId });
    if (!settings) return null;
    if (await this.authorization.can(ProfilePolicy, 'view', viewer, settings))
      return settings;
    if (!viewer) return null;
    // Asked only when it decides: most profiles are open to the viewer.
    const friend =
      (await this.follows.friendship(viewer.actorId, actorId, manager)) ===
      'friends';
    return (await this.authorization.can(
      ProfilePolicy,
      'view',
      viewer,
      settings,
      friend,
    ))
      ? settings
      : null;
  }

  /**
   * Whether the viewer may find this local person, to ask them to be
   * friends or write to them (`ProfilePolicy.meet`), banned or not.
   */
  async mayMeet(actorId: string, viewer: Viewer | null): Promise<boolean> {
    const settings = await this.settingsRows.findOneBy({ actorId });
    if (!settings) return false;
    return (
      (await this.authorization.can(ProfilePolicy, 'meet', viewer, settings)) ||
      (await this.settingsIfVisible(actorId, viewer)) !== null
    );
  }

  /** Summaries of the given actors, by id; unknown ids are left out. */
  async summaries(ids: readonly string[]): Promise<Map<string, ActorSummary>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const [actors, appearances, personas, banned] = await Promise.all([
      this.db.getRepository(Actor).findBy({ id: In(unique) }),
      this.appearances.findBy({ actorId: In(unique) }),
      this.db.getRepository(Persona).find({
        select: { actorId: true, deletedAt: true },
        where: { actorId: In(unique) },
      }),
      this.bannedAmong(unique),
    ]);
    const accents = new Map(appearances.map((a) => [a.actorId, a.accent]));
    const deleted = new Map(
      personas.map((persona) => [persona.actorId, persona.deletedAt !== null]),
    );
    const images = await this.media.images(
      appearances.map((a) => a.avatarMediaId),
    );
    const avatars = new Map(
      appearances.map((a) => [
        a.actorId,
        a.avatarMediaId ? images.get(a.avatarMediaId) : undefined,
      ]),
    );
    return new Map(
      actors.map((actor) => [
        actor.id,
        {
          id: actor.id,
          type: isPersonaElsewhere(actor) ? 'persona' : actor.type,
          username: actor.username,
          handle: this.handleOf(actor),
          displayName: actor.displayName,
          // Banned: the banned picture stands in for the avatar, and no mark.
          verified: actor.verified && !banned.has(actor.id),
          url: actor.uri,
          banned: banned.has(actor.id),
          avatar: banned.has(actor.id) ? null : (avatars.get(actor.id) ?? null),
          // A persona's row is gone only with its owner's account: as deleted.
          persona:
            actor.type === 'persona'
              ? {
                  accent: accents.get(actor.id) ?? 'sand',
                  deleted: deleted.get(actor.id) ?? true,
                }
              : isPersonaElsewhere(actor)
                ? // One deleted with what it wrote has no name left.
                  { accent: 'sand', deleted: actor.displayName === null }
                : null,
        },
      ]),
    );
  }

  /** The signed-in user's own profile, every field included. */
  own(user: User): Promise<ProfileView> {
    return this.viewOf(this.actorOf(user), user);
  }

  async update(user: User, input: UpdateProfileInput): Promise<ProfileView> {
    const actor = this.actorOf(user);
    const {
      displayName,
      summary,
      links,
      location,
      music,
      quote,
      birthDate,
      birthDateVisibility,
    } = input;
    const { accent, coverPattern, layout, avatarMediaId, coverMediaId } = input;
    // What other servers show of them (FederatedActors.document()).
    const shownElsewhere = [
      displayName,
      summary,
      avatarMediaId,
      coverMediaId,
    ].some((value) => value !== undefined);
    await this.db.transaction(async (manager) => {
      if (avatarMediaId)
        await this.media.claim(manager, actor.id, [avatarMediaId], 'avatar');
      if (coverMediaId)
        await this.media.claim(manager, actor.id, [coverMediaId], 'cover');
      await updateIfAny(
        manager,
        Actor,
        { id: actor.id },
        { displayName, summary },
      );
      await updateIfAny(
        manager,
        Profile,
        { actorId: actor.id },
        { links, location, music, quote, birthDate, birthDateVisibility },
      );
      await updateIfAny(
        manager,
        ProfileAppearance,
        { actorId: actor.id },
        { accent, coverPattern, layout, avatarMediaId, coverMediaId },
      );
      if (shownElsewhere)
        await this.outbox.add(manager, actorUpdated({ actorId: actor.id }));
    });
    if (shownElsewhere) this.outbox.notify();
    this.activity.record('profile.updated', {
      userId: user.id,
      actorId: actor.id,
    });
    const updated = await this.db
      .getRepository(Actor)
      .findOneByOrFail({ id: actor.id });
    return this.viewOf(updated, user);
  }

  settings(user: User): Promise<ProfileSettingsView> {
    return this.settingsOf(user.actorId, user);
  }

  async updateSettings(
    user: User,
    input: UpdateSettingsInput,
  ): Promise<ProfileSettingsView> {
    const { profileVisibility, wallPolicy, locale, colorScheme } = input;
    const told = await this.db.transaction(async (manager) => {
      await updateIfAny(
        manager,
        ProfileSettings,
        { actorId: user.actorId },
        { wallPolicy },
      );
      await updateIfAny(
        manager,
        User,
        { id: user.id },
        { locale, colorScheme },
      );
      if (profileVisibility === undefined) return false;
      const { profileVisibility: before } = await manager.findOneOrFail(
        ProfileSettings,
        {
          where: { actorId: user.actorId },
          lock: { mode: 'pessimistic_write' },
        },
      );
      if (before === profileVisibility) return false;
      await manager.update(
        ProfileSettings,
        { actorId: user.actorId },
        { profileVisibility },
      );
      // Only opening or hiding it: to other servers, a profile for
      // signed-in people and one for friends are hidden alike.
      if (before !== 'everyone' && profileVisibility !== 'everyone')
        return false;
      // Hidden: their hidden document goes out this once (ActorFederation).
      await this.outbox.add(
        manager,
        actorUpdated({
          actorId: user.actorId,
          ...(profileVisibility !== 'everyone' && { hidden: true }),
        }),
      );
      return true;
    });
    if (told) this.outbox.notify();
    this.activity.record('profile.settings_updated', {
      userId: user.id,
      actorId: user.actorId,
    });
    return this.settingsOf(user.actorId, {
      locale: locale ?? user.locale,
      colorScheme: colorScheme ?? user.colorScheme,
    });
  }

  /** The account's own preferences come from `users`, the rest from `profile_settings`. */
  private async settingsOf(
    actorId: string,
    account: Pick<User, 'locale' | 'colorScheme'>,
  ): Promise<ProfileSettingsView> {
    const row = await this.settingsRows.findOneByOrFail({ actorId });
    return {
      profileVisibility: row.profileVisibility,
      wallPolicy: row.wallPolicy,
      locale: account.locale,
      colorScheme: account.colorScheme,
    };
  }

  /** `settings`: the profile's, already read for this viewer. */
  private async viewOf(
    actor: Actor,
    viewer: Viewer | null,
    settings?: ProfileSettings,
  ): Promise<ProfileView> {
    settings ??= await this.visibleSettings(actor.id, viewer);
    const isOwner = viewer?.actorId === actor.id;
    // Someone of another server is not signed in here: they see what a
    // visitor sees.
    const signedIn = viewer !== null && viewer.id !== null;
    const [
      profile,
      appearance,
      groups,
      friends,
      posts,
      stickerPacks,
      albumPhotos,
      postPhotoCount,
      friendship,
    ] = await Promise.all([
      this.profiles.findOneBy({ actorId: actor.id }),
      this.appearances.findOneBy({ actorId: actor.id }),
      this.db
        .getRepository(GroupMember)
        .countBy({ memberActorId: actor.id, status: 'active' }),
      this.follows.friendCount(actor.id),
      whereShownElsewhere(
        whereVisible(
          whereTopLevel(
            this.db
              .getRepository(Post)
              .createQueryBuilder('post')
              .where('post.wallActorId = :wall', { wall: actor.id }),
            'post',
          ),
          'post',
          viewer?.actorId ?? null,
        ),
        'post',
        viewer,
      ).getCount(),
      this.db.manager.countBy(StickerPack, {
        ownerActorId: actor.id,
        visibility: 'public',
        deletedAt: IsNull(),
      }),
      this.db
        .getRepository(AlbumPhoto)
        .createQueryBuilder('photo')
        .innerJoin('photo.album', 'album')
        .where('album.ownerActorId = :owner', { owner: actor.id })
        .getCount(),
      postPhotos(this.db, actor.id, viewer).getCount(),
      viewer && !isOwner
        ? this.follows.friendship(viewer.actorId, actor.id)
        : undefined,
    ]);
    if (!profile || !appearance) throw notFound();
    const images = await this.media.images([
      appearance.avatarMediaId,
      appearance.coverMediaId,
    ]);

    const username = actor.username ?? '';
    const birthDateShown =
      isOwner ||
      profile.birthDateVisibility === 'everyone' ||
      (profile.birthDateVisibility === 'signed_in' && signedIn);
    // A block the owner took off the page stays theirs to edit, unseen by others.
    const blockShown = (section: 'music' | 'quote') =>
      isOwner || appearance.layout.sections.includes(section);
    return {
      username,
      handle: this.urls.handle(username),
      url: actor.uri,
      displayName: actor.displayName,
      verified: actor.verified,
      summary: actor.summary,
      links: profile.links,
      location: profile.location,
      music: blockShown('music') ? profile.music : null,
      quote: blockShown('quote') ? profile.quote : null,
      ...(birthDateShown && { birthDate: profile.birthDate }),
      ...(isOwner && { birthDateVisibility: profile.birthDateVisibility }),
      appearance: {
        accent: appearance.accent,
        coverPattern: appearance.coverPattern,
        layout: appearance.layout,
        avatar: images.get(appearance.avatarMediaId ?? '') ?? null,
        cover: images.get(appearance.coverMediaId ?? '') ?? null,
      },
      counts: {
        posts,
        groups,
        friends,
        stickerPacks,
        photos: albumPhotos + postPhotoCount,
      },
      isOwner,
      banned: false,
      // Their own page only: what the app needs to show the Moderation page.
      ...(isOwner && 'role' in viewer && { admin: viewer.role === 'admin' }),
      ...(friendship && { friendship }),
      permissions: {
        post: signedIn && canPostOnWall(settings.wallPolicy, isOwner),
      },
      createdAt: actor.createdAt,
    };
  }

  /** Of these actor ids, the people of this server whose account is banned. */
  async bannedAmong(
    actorIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Set<string>> {
    const rows = await (manager ?? this.db).getRepository(User).find({
      select: { actorId: true },
      where: { actorId: In([...actorIds]), disabledAt: Not(IsNull()) },
    });
    return new Set(rows.map((row) => row.actorId));
  }

  /**
   * A profile for friends only, for someone signed in here who isn't one:
   * whose it is, and where the two stand, so they can ask to be friends.
   */
  private async friendsOnlyView(
    actor: Actor,
    viewer: Viewer | null,
  ): Promise<ProfileView> {
    const [appearance, friendship] = await Promise.all([
      this.appearances.findOneBy({ actorId: actor.id }),
      viewer ? this.follows.friendship(viewer.actorId, actor.id) : undefined,
    ]);
    const avatarId = appearance?.avatarMediaId ?? null;
    const images = await this.media.images([avatarId]);
    const view = this.nameOnlyView(actor);
    return {
      ...view,
      verified: actor.verified,
      appearance: {
        ...view.appearance,
        avatar: images.get(avatarId ?? '') ?? null,
      },
      friendsOnly: true,
      ...(friendship && { friendship }),
    };
  }

  /** A banned person's profile: their name and handle, and nothing else. */
  private bannedView(actor: Actor): ProfileView {
    return { ...this.nameOnlyView(actor), banned: true };
  }

  private nameOnlyView(actor: Actor): ProfileView {
    const username = actor.username ?? '';
    return {
      username,
      handle: this.urls.handle(username),
      url: actor.uri,
      displayName: actor.displayName,
      verified: false,
      summary: null,
      links: [],
      location: null,
      music: null,
      quote: null,
      appearance: {
        accent: 'sand',
        coverPattern: 'weave',
        layout: { sections: [] },
        avatar: null,
        cover: null,
      },
      counts: { posts: 0, groups: 0, friends: 0, stickerPacks: 0, photos: 0 },
      isOwner: false,
      banned: false,
      permissions: { post: false },
      createdAt: actor.createdAt,
    };
  }

  private handleOf(actor: Actor): string | null {
    if (!actor.username) return null;
    return actor.domain
      ? `@${actor.username}@${actor.domain}`
      : this.urls.handle(actor.username);
  }

  /** Authentication loads the actor with the user (UsersService.findActiveById). */
  private actorOf(user: User): Actor {
    if (!user.actor)
      throw new Error('The signed-in user was loaded without its actor');
    return user.actor;
  }
}
