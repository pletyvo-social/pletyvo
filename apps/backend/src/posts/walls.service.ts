import { HttpStatus, Injectable } from '@nestjs/common';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { AppException } from '../common/app.exception.js';
import { FollowsService } from '../follows/follows.service.js';
import type { GroupRole } from '../groups/group-options.js';
import { GroupsService } from '../groups/groups.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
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
