import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthorizationService } from '@nestjs/authorization';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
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
import type { Viewer } from '../common/viewer.js';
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
 * settings, a group's is open to everyone. A person on another server has
 * a wall here too, holding the posts their server sent and those it showed
 * people here on their page (RemotePeopleService, through
 * PostsService.wall()): for people signed in here, and closed to them
 * (`remoteWall()`).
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
    @InjectRepository(Actor) private readonly actorRows: Repository<Actor>,
  ) {}

  /**
   * The wall of a local person or group by name or handle (`me`: the
   * viewer's own), if the viewer may see it; a 404 otherwise.
   */
  async byName(name: string, viewer: Viewer | null): Promise<Wall> {
    let actor: Actor | null = null;
    if (name === 'me') {
      // Only someone signed in here has a wall of their own here.
      actor =
        viewer && 'actor' in viewer ? ((viewer as User).actor ?? null) : null;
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
  async byActorId(
    actorId: string,
    viewer: Viewer | null,
  ): Promise<Wall | null> {
    const actor = await this.actors.findById(actorId);
    return actor && this.of(actor, viewer);
  }

  /**
   * Of these actors (posts' walls), those whose wall the viewer may see, as
   * `byActorId` finds each one, in five queries however many there are: a
   * group's here, a person's whose profile the viewer may see and who isn't
   * banned, or, for a viewer signed in, a person's or a group's on another
   * server (`remoteWall()`).
   */
  async visibleOf(
    actorIds: readonly string[],
    viewer: Viewer | null,
  ): Promise<Set<string>> {
    const ids = [...new Set(actorIds)];
    if (ids.length === 0) return new Set();
    const [groups, people, banned, friends, remoteWalls] = await Promise.all([
      this.groupRows.find({
        select: { actorId: true },
        where: { actorId: In(ids) },
      }),
      this.settingsRows.findBy({ actorId: In(ids) }),
      this.profiles.bannedAmong(ids),
      viewer
        ? this.follows.friendsAmong(viewer.actorId, ids)
        : new Set<string>(),
      viewer
        ? this.actorRows.find({
            select: { id: true },
            where: {
              id: In(ids),
              type: In(['person', 'group']),
              domain: Not(IsNull()),
            },
          })
        : [],
    ]);
    const visible = new Set([
      ...groups.map((group) => group.actorId),
      ...remoteWalls.map((actor) => actor.id),
    ]);
    for (const settings of people) {
      // A banned person's wall is hidden, as `byActorId` hides it.
      if (banned.has(settings.actorId)) continue;
      if (
        await this.authorization.can(
          ProfilePolicy,
          'view',
          viewer,
          settings,
          friends.has(settings.actorId),
        )
      ) {
        visible.add(settings.actorId);
      }
    }
    return visible;
  }

  private async of(actor: Actor, viewer: Viewer | null): Promise<Wall | null> {
    // A persona writes on its group's wall, and has none of its own.
    if (actor.type === 'persona') return null;
    // A group on another server: remoteWall(), for its members here.
    if (actor.type === 'group' && actor.domain === null) {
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
    if (actor.domain !== null) return this.remoteWall(actor, viewer);
    const [settings, friendship] = await Promise.all([
      this.profiles.settingsIfShown(actor.id, viewer),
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

  /**
   * A person's on another server, for people signed in here: what decides
   * who sees their profile is on their server, so it is read as the walls
   * of people whose profile is for signed-in people only. Nobody here
   * writes on it (`owner_only`, and its owner isn't here).
   */
  private async remoteWall(
    actor: Actor,
    viewer: Viewer | null,
  ): Promise<Wall | null> {
    if (!viewer) return null;
    // A group's on another server, whose posts people here who are its
    // members read here (kept by RemotePosts): their role is their copy of
    // their membership's. Nobody here writes on it.
    if (actor.type === 'group') {
      const role = await this.groups.roleOf(actor.id, viewer.actorId);
      return {
        actor,
        role,
        friend: false,
        rules: { type: 'group', postPolicy: 'admins', role: null },
      };
    }
    const friendship = await this.follows.friendship(viewer.actorId, actor.id);
    return {
      actor,
      role: null,
      friend: friendship === 'friends',
      rules: { type: 'person', actorId: actor.id, wallPolicy: 'owner_only' },
    };
  }
}
