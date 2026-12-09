import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthorizationService } from '@nestjs/authorization';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, type EntityManager, Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import type { Locale } from '../i18n/locales.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { User } from '../users/user.entity.js';
import { ProfileAppearance } from './profile-appearance.entity.js';
import type {
  Accent,
  BirthDateVisibility,
  CoverPattern,
  ProfileLayout,
  ProfileLink,
  ProfileVisibility,
  WallPolicy,
} from './profile-options.js';
import { ProfileSettings } from './profile-settings.entity.js';
import { Profile } from './profile.entity.js';
import { ProfilePolicy } from './profile.policy.js';
import type {
  UpdateProfileInput,
  UpdateSettingsInput,
} from './profile.schemas.js';

/** A person's profile as one viewer may see it. */
export interface ProfileView {
  username: string;
  /** `@username@domain`. */
  handle: string;
  /** The actor's federated address. */
  url: string;
  displayName: string | null;
  summary: string | null;
  links: ProfileLink[];
  location: string | null;
  /** Present when the viewer may see it. */
  birthDate?: string | null;
  /** The owner's choice; shown to the owner only. */
  birthDateVisibility?: BirthDateVisibility;
  appearance: {
    accent: Accent;
    coverPattern: CoverPattern;
    layout: ProfileLayout;
    avatarMediaId: string | null;
    coverMediaId: string | null;
  };
  isOwner: boolean;
  createdAt: Date;
}

export interface ProfileSettingsView {
  profileVisibility: ProfileVisibility;
  wallPolicy: WallPolicy;
  locale: Locale;
}

const notFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'PROFILE_NOT_FOUND',
    'errors.profiles.notFound',
  );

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
  ) {}

  /** The default rows for a new local person, in the registration's transaction. */
  async createDefaults(actorId: string, manager: EntityManager): Promise<void> {
    await manager.insert(Profile, { actorId });
    await manager.insert(ProfileAppearance, { actorId });
    await manager.insert(ProfileSettings, { actorId });
  }

  /**
   * A local person's profile for `viewer` (null: not signed in). A profile
   * the viewer may not see is a 404, like one that doesn't exist.
   */
  async view(username: string, viewer: User | null): Promise<ProfileView> {
    const actor = await this.actors.findLocal(username);
    if (!actor || actor.type !== 'person') throw notFound();
    return this.viewOf(actor, viewer);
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
      birthDate,
      birthDateVisibility,
    } = input;
    const { accent, coverPattern, layout } = input;
    await this.db.transaction(async (manager) => {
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
        { links, location, birthDate, birthDateVisibility },
      );
      await updateIfAny(
        manager,
        ProfileAppearance,
        { actorId: actor.id },
        { accent, coverPattern, layout },
      );
    });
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
    return this.settingsOf(user.actorId, user.locale);
  }

  async updateSettings(
    user: User,
    input: UpdateSettingsInput,
  ): Promise<ProfileSettingsView> {
    const { profileVisibility, wallPolicy, locale } = input;
    await this.db.transaction(async (manager) => {
      await updateIfAny(
        manager,
        ProfileSettings,
        { actorId: user.actorId },
        { profileVisibility, wallPolicy },
      );
      await updateIfAny(manager, User, { id: user.id }, { locale });
    });
    this.activity.record('profile.settings_updated', {
      userId: user.id,
      actorId: user.actorId,
    });
    return this.settingsOf(user.actorId, locale ?? user.locale);
  }

  private async settingsOf(
    actorId: string,
    locale: Locale,
  ): Promise<ProfileSettingsView> {
    const row = await this.settingsRows.findOneByOrFail({ actorId });
    return {
      profileVisibility: row.profileVisibility,
      wallPolicy: row.wallPolicy,
      locale,
    };
  }

  private async viewOf(
    actor: Actor,
    viewer: User | null,
  ): Promise<ProfileView> {
    const [profile, appearance, settings] = await Promise.all([
      this.profiles.findOneBy({ actorId: actor.id }),
      this.appearances.findOneBy({ actorId: actor.id }),
      this.settingsRows.findOneBy({ actorId: actor.id }),
    ]);
    if (!profile || !appearance || !settings) throw notFound();
    if (
      !(await this.authorization.can(ProfilePolicy, 'view', viewer, settings))
    ) {
      throw notFound();
    }

    const username = actor.username ?? '';
    const isOwner = viewer?.actorId === actor.id;
    const birthDateShown =
      isOwner ||
      profile.birthDateVisibility === 'everyone' ||
      (profile.birthDateVisibility === 'signed_in' && viewer !== null);
    return {
      username,
      handle: this.urls.handle(username),
      url: actor.uri,
      displayName: actor.displayName,
      summary: actor.summary,
      links: profile.links,
      location: profile.location,
      ...(birthDateShown && { birthDate: profile.birthDate }),
      ...(isOwner && { birthDateVisibility: profile.birthDateVisibility }),
      appearance: {
        accent: appearance.accent,
        coverPattern: appearance.coverPattern,
        layout: appearance.layout,
        avatarMediaId: appearance.avatarMediaId,
        coverMediaId: appearance.coverMediaId,
      },
      isOwner,
      createdAt: actor.createdAt,
    };
  }

  /** Authentication loads the actor with the user (UsersService.findActiveById). */
  private actorOf(user: User): Actor {
    if (!user.actor)
      throw new Error('The signed-in user was loaded without its actor');
    return user.actor;
  }
}

/** Updates the given columns of one row; `undefined` ones are left alone, and none at all is a no-op. */
async function updateIfAny<T extends object>(
  manager: EntityManager,
  entity: new () => T,
  where: Partial<T>,
  changes: Partial<Record<keyof T, unknown>>,
): Promise<void> {
  const set = Object.fromEntries(
    Object.entries(changes).filter(([, value]) => value !== undefined),
  );
  if (Object.keys(set).length === 0) return;
  await manager.update(entity, where as never, set as never);
}
