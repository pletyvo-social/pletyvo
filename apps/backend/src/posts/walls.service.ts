import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthorizationService } from '@nestjs/authorization';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { AppException } from '../common/app.exception.js';
import { FollowsService } from '../follows/follows.service.js';
import type { GroupRole } from '../groups/group-options.js';
import { Group } from '../groups/group.entity.js';
import { GroupsService } from '../groups/groups.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { ProfileSettings } from '../profiles/profile-settings.entity.js';
import { ProfilePolicy } from '../profiles/profile.policy.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { User } from '../users/user.entity.js';
import type { WallRules } from './post.policy.js';

/** A wall the viewer may see, and where they stand with it. */
export interface Wall {
  /** The person or group whose wall it is. */
  actor: Actor;
  /** Who may post on it. */
  rules: WallRules;
  /** The viewer's role, when it's a group's wall and they're an active member. */
  role: GroupRole | null;
  /** Whether the viewer and the wall's owner are friends (a person's wall). */
  friend: boolean;
}

/**
 * People's and groups' walls. Names share one namespace, so a wall is found
 * by name without saying which: a person's wall follows their privacy
 * settings, a group's is open to everyone.
 */
@Injectable()
export class WallsService {
  constructor(
    private readonly actors: ActorsService,
    private readonly profiles: ProfilesService,
    private readonly groups: GroupsService,
    private readonly follows: FollowsService,
    private readonly urls: InstanceUrls,
    private readonly authorization: AuthorizationService,
    @InjectRepository(Group) private readonly groupRows: Repository<Group>,
    @InjectRepository(ProfileSettings)
    private readonly settingsRows: Repository<ProfileSettings>,
  ) {}

  /**
   * The wall of a local person or group by name or handle (`me`: the
   * viewer's own), if the viewer may see it; a 404 otherwise.
   */
  async byName(name: string, viewer: User | null): Promise<Wall> {
    let actor: Actor | null = null;
    if (name === 'me') {
      actor = viewer?.actor ?? null;
    } else {
      const local = this.urls.localName(name);
      actor = local ? await this.actors.findLocal(local) : null;
    }
    const wall = actor && (await this.of(actor, viewer));
    if (!wall) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'WALL_NOT_FOUND',
        'errors.posts.wallNotFound',
      );
    }
    return wall;
  }

  /** The wall of `actorId` (a post's), if the viewer may see it. */
  async byActorId(actorId: string, viewer: User | null): Promise<Wall | null> {
    const actor = await this.actors.findById(actorId);
    return actor && this.of(actor, viewer);
  }

  /**
   * Of these actors (posts' walls), those whose wall the viewer may see, as
   * `byActorId` finds each one, in two queries however many there are: a
   * group's, or a person's whose profile the viewer may see.
   */
  async visibleOf(
    actorIds: readonly string[],
    viewer: User | null,
  ): Promise<Set<string>> {
    const ids = [...new Set(actorIds)];
    if (ids.length === 0) return new Set();
    const [groups, people] = await Promise.all([
      this.groupRows.find({
        select: { actorId: true },
        where: { actorId: In(ids) },
      }),
      this.settingsRows.findBy({ actorId: In(ids) }),
    ]);
    const visible = new Set(groups.map((group) => group.actorId));
    for (const settings of people) {
      if (
        await this.authorization.can(ProfilePolicy, 'view', viewer, settings)
      ) {
        visible.add(settings.actorId);
      }
    }
    return visible;
  }

  private async of(actor: Actor, viewer: User | null): Promise<Wall | null> {
    if (actor.type === 'group') {
      const [group, role] = await Promise.all([
        this.groups.findSettings(actor.id),
        this.groups.roleOf(actor.id, viewer?.actorId ?? null),
      ]);
      if (!group) return null;
      return {
        actor,
        role,
        friend: false,
        rules: { type: 'group', postPolicy: group.postPolicy, role },
      };
    }
    const [settings, friendship] = await Promise.all([
      this.profiles.settingsIfVisible(actor.id, viewer),
      viewer ? this.follows.friendship(viewer.actorId, actor.id) : null,
    ]);
    if (!settings) return null;
    return {
      actor,
      role: null,
      friend: friendship === 'friends',
      rules: {
        type: 'person',
        actorId: actor.id,
        wallPolicy: settings.wallPolicy,
      },
    };
  }
}
