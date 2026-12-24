import { randomInt } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthorizationService } from '@nestjs/authorization';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Outbox } from '@nestjs/outbox';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  type EntityManager,
  In,
  IsNull,
  Repository,
} from 'typeorm';
import { generateActorKeys } from '../actors/actor-keys.js';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import { updateIfAny } from '../common/update-if-any.js';
import { postChange } from '../federation/federation-outbox.js';
import { lockGroup } from '../groups/group-lock.js';
import type { Group } from '../groups/group.entity.js';
import type { GroupRole } from '../groups/group-options.js';
import { groupNotFound, GroupsService } from '../groups/groups.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { MediaService } from '../media/media.service.js';
import { deletePost } from '../posts/delete-post.js';
import { Post } from '../posts/post.entity.js';
import { POST_EVENTS, type PostEvent } from '../posts/post.events.js';
import { ProfileAppearance } from '../profiles/profile-appearance.entity.js';
import type { WrittenBy } from '../profiles/profile.views.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { Viewer } from '../common/viewer.js';
import { MAX_PERSONAS_PER_GROUP } from './persona-options.js';
import { Persona } from './persona.entity.js';
import { PersonaPolicy } from './persona.policy.js';
import type {
  CreatePersonaInput,
  DeletePersonaQuery,
  UpdatePersonaInput,
} from './persona.schemas.js';
import type { PersonaList, PersonaView } from './persona.views.js';

export const personaNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'PERSONA_NOT_FOUND',
    'errors.personas.notFound',
  );

const notAMember = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    'NOT_A_MEMBER',
    'errors.groups.notAMember',
  );

const NAME_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/**
 * A new persona's name, for its address and handle: `p_` and 12 random
 * letters and digits, so it tells nothing of whose it is.
 */
export function newPersonaName(): string {
  let name = 'p_';
  for (let n = 0; n < 12; n++) name += NAME_ALPHABET[randomInt(36)];
  return name;
}

/** Tries at a free name: a taken one is all but impossible, but possible. */
const NAME_TRIES = 3;

/**
 * Personas: profiles people make for one group each, to write there in
 * another name (PostAs). Each is a local actor of type `persona`, with its
 * keys, so what it writes federates in its own name.
 */
@Injectable()
export class PersonasService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(Persona) private readonly personas: Repository<Persona>,
    @InjectRepository(ProfileAppearance)
    private readonly appearances: Repository<ProfileAppearance>,
    @InjectRepository(Actor) private readonly actorRows: Repository<Actor>,
    private readonly actors: ActorsService,
    private readonly groups: GroupsService,
    private readonly profiles: ProfilesService,
    private readonly media: MediaService,
    private readonly urls: InstanceUrls,
    private readonly authorization: AuthorizationService,
    private readonly activity: ActivityLog,
    private readonly clock: Clock,
    private readonly outbox: Outbox<EntityManager>,
    private readonly events: EventEmitter2,
  ) {}

  /** The persona whose actor this is, deleted or not. */
  find(actorId: string): Promise<Persona | null> {
    return this.personas.findOneBy({ actorId });
  }

  /** Of these actors, the personas, by actor id. */
  async findMany(actorIds: readonly string[]): Promise<Map<string, Persona>> {
    const ids = [...new Set(actorIds)];
    if (ids.length === 0) return new Map();
    const rows = await this.personas.findBy({ actorId: In(ids) });
    return new Map(rows.map((row) => [row.actorId, row]));
  }

  /**
   * The person behind a persona, for a viewer who may know (PersonaPolicy);
   * `role` is the viewer's in the persona's group.
   */
  async writtenBy(
    viewer: Viewer | null,
    persona: Persona,
    role: GroupRole | null,
    owner: WrittenBy['actor'] | undefined,
  ): Promise<WrittenBy | null> {
    if (
      !owner ||
      !(await this.authorization.can(
        PersonaPolicy,
        'seeOwner',
        viewer,
        persona,
        role,
      ))
    ) {
      return null;
    }
    // Members no longer see who was behind a deleted one.
    const visibleTo = persona.deletedAt ? 'moderators' : persona.ownerVisibleTo;
    return { actor: owner, visibleTo };
  }

  /** The user's live personas in a group, while they're an active member. */
  async mine(user: Viewer, slug: string): Promise<PersonaList> {
    const { actor: group } = await this.groups.find(slug);
    if (!(await this.groups.roleOf(group.id, user.actorId))) throw notAMember();
    const rows = await this.personas.find({
      where: {
        groupActorId: group.id,
        ownerActorId: user.actorId,
        deletedAt: IsNull(),
      },
      order: { createdAt: 'ASC', actorId: 'ASC' },
    });
    return { items: await this.views(rows, user) };
  }

  /**
   * A new persona of the user's in the group: for active members, while the
   * group allows them, up to MAX_PERSONAS_PER_GROUP live ones each.
   */
  async create(
    user: Viewer,
    slug: string,
    input: CreatePersonaInput,
  ): Promise<PersonaView> {
    const { actor: groupActor, group } = await this.groups.find(slug);
    // The cheap checks first: a refused request makes no keys. They're
    // made again under the group's lock, which is what holds.
    await this.mayCreate(this.db.manager, user, group);
    // CPU-heavy: before the transaction, so it doesn't hold a connection.
    const keys = await generateActorKeys();
    for (let tries = 1; ; tries++) {
      try {
        const actorId = await this.db.transaction((manager) =>
          this.insert(manager, user, groupActor.id, input, keys),
        );
        this.activity.record('persona.created', {
          userId: user.id ?? undefined,
          actorId: user.actorId,
          groupId: groupActor.id,
          targetActorId: actorId,
        });
        return this.viewOf(actorId, user);
      } catch (error) {
        const taken =
          error instanceof AppException && error.errorCode === 'NAME_TAKEN';
        if (!taken || tries === NAME_TRIES) throw error;
      }
    }
  }

  async update(
    user: Viewer,
    name: string,
    input: UpdatePersonaInput,
  ): Promise<PersonaView> {
    const persona = await this.managed(user, name);
    const { name: displayName, bio: summary, ownerVisibleTo } = input;
    const { accent, avatarMediaId } = input;
    await this.db.transaction(async (manager) => {
      // Deleted meanwhile, it stays deleted: nothing is written back.
      await this.lockManaged(manager, user, persona);
      if (avatarMediaId)
        await this.media.claim(
          manager,
          user.actorId,
          [avatarMediaId],
          'avatar',
        );
      await updateIfAny(
        manager,
        Actor,
        { id: persona.actorId },
        { displayName, summary },
      );
      await updateIfAny(
        manager,
        ProfileAppearance,
        { actorId: persona.actorId },
        { accent, avatarMediaId },
      );
      await updateIfAny(
        manager,
        Persona,
        { actorId: persona.actorId },
        { ownerVisibleTo },
      );
    });
    this.activity.record('persona.updated', {
      userId: user.id ?? undefined,
      actorId: user.actorId,
      groupId: persona.groupActorId,
      targetActorId: persona.actorId,
    });
    return this.viewOf(persona.actorId, user);
  }

  /**
   * Deletes it for good: it is its owner's no more, and nobody writes as it
   * again. What it wrote stays as it was, under its name and avatar; with
   * `withPosts`, every post and comment of it goes too (as their deletion
   * does, other servers told), and its name, bio and avatar with them.
   */
  async remove(
    user: Viewer,
    name: string,
    { withPosts }: DeletePersonaQuery = { withPosts: false },
  ): Promise<void> {
    const persona = await this.managed(user, name);
    const deleted = await this.db.transaction(async (manager) => {
      await this.lockManaged(manager, user, persona);
      await manager.update(
        Persona,
        { actorId: persona.actorId },
        { deletedAt: new Date(this.clock.now()) },
      );
      if (!withPosts) return [];
      await manager.update(
        Actor,
        { id: persona.actorId },
        { displayName: null, summary: null },
      );
      await manager.update(
        ProfileAppearance,
        { actorId: persona.actorId },
        { avatarMediaId: null },
      );
      return this.deleteWritten(manager, persona.actorId);
    });
    // After the commit: other servers hear of it from the outbox, the
    // app's listeners (notifications) from the events.
    this.outbox.notify();
    for (const post of deleted) {
      this.events.emit(
        post.replyToPostId ? POST_EVENTS.commentDeleted : POST_EVENTS.deleted,
        { postId: post.id } satisfies PostEvent,
      );
    }
    this.activity.record('persona.deleted', {
      userId: user.id ?? undefined,
      actorId: user.actorId,
      groupId: persona.groupActorId,
      targetActorId: persona.actorId,
    });
  }

  /**
   * Deletes what the persona wrote, posts first (their comments go with
   * them), then its comments under others' posts; each as `deletePost()`
   * does, its deletion recorded for other servers. Answers what it deleted.
   */
  private async deleteWritten(
    manager: EntityManager,
    actorId: string,
  ): Promise<Pick<Post, 'id' | 'replyToPostId'>[]> {
    const written = await manager.find(Post, {
      select: { id: true, replyToPostId: true },
      where: { authorActorId: actorId, deletedAt: IsNull() },
      order: { id: 'ASC' },
    });
    const posts = written.filter((post) => !post.replyToPostId);
    const comments = written.filter((post) => post.replyToPostId);
    const deleted: Pick<Post, 'id' | 'replyToPostId'>[] = [];
    for (const post of [...posts, ...comments]) {
      if (!(await deletePost(manager, post))) continue;
      await this.outbox.add(manager, postChange(post, 'deleted'));
      deleted.push(post);
    }
    return deleted;
  }

  /** A persona's card, by name or handle; deleted ones too. */
  async view(name: string, viewer: Viewer | null): Promise<PersonaView> {
    const persona = await this.byName(name);
    if (!persona) throw personaNotFound();
    return this.viewOf(persona.actorId, viewer);
  }

  private async insert(
    manager: EntityManager,
    user: Viewer,
    groupActorId: string,
    input: CreatePersonaInput,
    keys: Awaited<ReturnType<typeof generateActorKeys>>,
  ): Promise<string> {
    // One at a time per group, so the limit and the setting hold.
    const group = await lockGroup(manager, groupActorId);
    if (!group) throw groupNotFound();
    await this.mayCreate(manager, user, group);
    if (input.avatarMediaId) {
      await this.media.claim(
        manager,
        user.actorId,
        [input.avatarMediaId],
        'avatar',
      );
    }
    const actor = await this.actors.createLocal(
      {
        type: 'persona',
        name: newPersonaName(),
        displayName: input.name,
        summary: input.bio,
      },
      { manager, keys },
    );
    await manager.insert(Persona, {
      actorId: actor.id,
      ownerActorId: user.actorId,
      groupActorId,
      ownerVisibleTo: input.ownerVisibleTo,
    });
    await manager.insert(ProfileAppearance, {
      actorId: actor.id,
      accent: input.accent,
      avatarMediaId: input.avatarMediaId,
    });
    return actor.id;
  }

  /**
   * Whether the user may make another persona in the group: an active
   * member, while the group allows them, below the limit; refused otherwise.
   */
  private async mayCreate(
    manager: EntityManager,
    user: Viewer,
    group: Group,
  ): Promise<void> {
    if (!(await this.groups.roleOf(group.actorId, user.actorId, manager))) {
      throw notAMember();
    }
    if (!group.personasAllowed) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'PERSONAS_OFF',
        'errors.personas.off',
      );
    }
    const live = await manager.countBy(Persona, {
      groupActorId: group.actorId,
      ownerActorId: user.actorId,
      deletedAt: IsNull(),
    });
    if (live >= MAX_PERSONAS_PER_GROUP) {
      throw new AppException(
        HttpStatus.CONFLICT,
        'PERSONA_LIMIT',
        'errors.personas.limit',
        { max: MAX_PERSONAS_PER_GROUP },
      );
    }
  }

  /** A live persona the user may change; a 404 for anyone else. */
  private async managed(user: Viewer, name: string): Promise<Persona> {
    const persona = await this.byName(name);
    if (!persona || persona.deletedAt) throw personaNotFound();
    const role = await this.groups.roleOf(persona.groupActorId, user.actorId);
    if (
      !(await this.authorization.can(
        PersonaPolicy,
        'manage',
        user,
        persona,
        role,
      ))
    ) {
      throw personaNotFound();
    }
    return persona;
  }

  /**
   * Holds the persona as live, and its owner as an active member of its
   * group, until the transaction ends: the group's lock first (as every
   * change of membership takes it, and every write as a persona), then the
   * persona's. A ban, a departure or a deletion that came first is a 404.
   */
  private async lockManaged(
    manager: EntityManager,
    user: Viewer,
    persona: Persona,
  ): Promise<void> {
    await lockGroup(manager, persona.groupActorId);
    const role = await this.groups.roleOf(
      persona.groupActorId,
      user.actorId,
      manager,
    );
    if (!role) throw personaNotFound();
    await this.lockLive(manager, persona.actorId);
  }

  private async lockLive(
    manager: EntityManager,
    actorId: string,
  ): Promise<void> {
    const live = await manager.findOne(Persona, {
      where: { actorId, deletedAt: IsNull() },
      lock: { mode: 'pessimistic_write' },
    });
    if (!live) throw personaNotFound();
  }

  private async byName(name: string): Promise<Persona | null> {
    const local = this.urls.localName(name);
    const actor = local ? await this.actors.findLocal(local) : null;
    if (actor?.type !== 'persona') return null;
    return this.find(actor.id);
  }

  private async viewOf(
    actorId: string,
    viewer: Viewer | null,
  ): Promise<PersonaView> {
    const persona = await this.find(actorId);
    if (!persona) throw personaNotFound();
    const [view] = await this.views([persona], viewer);
    return view;
  }

  private async views(
    rows: Persona[],
    viewer: Viewer | null,
  ): Promise<PersonaView[]> {
    if (rows.length === 0) return [];
    const groupIds = rows.map((row) => row.groupActorId);
    const [summaries, actors, groups, roles] = await Promise.all([
      this.profiles.summaries(
        rows.flatMap((row) => [row.actorId, row.ownerActorId]),
      ),
      this.actorRows.findBy({ id: In(rows.map((row) => row.actorId)) }),
      this.actorRows.findBy({ id: In(groupIds) }),
      this.groups.rolesOf(viewer?.actorId ?? null, groupIds),
    ]);
    return Promise.all(
      rows.map(async (row) => {
        const actor = actors.find((a) => a.id === row.actorId)!;
        const group = groups.find((g) => g.id === row.groupActorId)!;
        const summary = summaries.get(row.actorId)!;
        const role = roles.get(row.groupActorId) ?? null;
        const slug = group.username!;
        return {
          actor: summary,
          bio: actor.summary,
          accent: summary.persona?.accent ?? 'sand',
          group: {
            slug,
            handle: this.urls.handle(slug),
            name: group.displayName ?? slug,
          },
          createdAt: row.createdAt,
          deleted: row.deletedAt !== null,
          writtenBy: await this.writtenBy(
            viewer,
            row,
            role,
            summaries.get(row.ownerActorId),
          ),
          ownerVisibleTo:
            viewer?.actorId === row.ownerActorId ? row.ownerVisibleTo : null,
          permissions: {
            edit:
              viewer !== null &&
              row.deletedAt === null &&
              (await this.authorization.can(
                PersonaPolicy,
                'manage',
                viewer,
                row,
                role,
              )),
          },
        };
      }),
    );
  }
}
