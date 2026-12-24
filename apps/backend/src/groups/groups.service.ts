import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthorizationService } from '@nestjs/authorization';
import { Outbox } from '@nestjs/outbox';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  Brackets,
  DataSource,
  type EntityManager,
  In,
  Repository,
} from 'typeorm';
import { generateActorKeys } from '../actors/actor-keys.js';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import { newId } from '../common/ids.js';
import { updateIfAny } from '../common/update-if-any.js';
import { actorUpdated } from '../federation/federation-outbox.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { MediaService } from '../media/media.service.js';
import { whereTopLevel, whereVisible } from '../posts/post-visibility.js';
import { Post } from '../posts/post.entity.js';
import { ProfileAppearance } from '../profiles/profile-appearance.entity.js';
import type { Viewer } from '../common/viewer.js';
import type { User } from '../users/user.entity.js';
import { lockGroup } from './group-lock.js';
import { GroupMember } from './group-member.entity.js';
import {
  canPostInGroup,
  canWriteAsGroup,
  type GroupRole,
} from './group-options.js';
import { Group } from './group.entity.js';
import { GroupPolicy } from './group.policy.js';
import {
  type CreateGroupInput,
  type GroupSearch,
  MAX_TOPICS_LISTED,
  type MyGroupsQuery,
  type UpdateGroupInput,
  type TopicsQuery,
} from './group.schemas.js';
import type {
  GroupPage,
  GroupSummary,
  GroupView,
  MembershipView,
  TopicList,
} from './group.views.js';

/**
 * How long one count of the topics answers `GET /group-topics`. The count
 * reads every group and anyone may ask, so the database makes it at most
 * once a minute, however many ask.
 */
export const TOPIC_COUNTS_TTL_MS = 60_000;
import { RemoteGroupsService } from './remote-groups.service.js';

/** A local group: its actor (slug, name, description) and its settings. */
export interface GroupRecord {
  actor: Actor;
  group: Group;
}

export const groupNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'GROUP_NOT_FOUND',
    'errors.groups.notFound',
  );

/** `%` and `_` match themselves in a LIKE pattern built from `text`. */
function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** The role of an active member; null for anyone else. */
export function activeRole(
  row: GroupMember | null | undefined,
): GroupRole | null {
  return row?.status === 'active' ? row.role : null;
}

export function membershipView(row: GroupMember): MembershipView {
  return { role: row.role, status: row.status, joinedAt: row.joinedAt };
}

@Injectable()
export class GroupsService {
  /** The latest count of the topics, running or done, and when it started. */
  private topicCounts: {
    at: number;
    items: Promise<TopicList['items']>;
  } | null = null;

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(Group) private readonly groups: Repository<Group>,
    @InjectRepository(GroupMember)
    private readonly members: Repository<GroupMember>,
    @InjectRepository(ProfileAppearance)
    private readonly appearances: Repository<ProfileAppearance>,
    private readonly actors: ActorsService,
    private readonly urls: InstanceUrls,
    private readonly authorization: AuthorizationService,
    private readonly activity: ActivityLog,
    private readonly media: MediaService,
    private readonly clock: Clock,
    private readonly remoteGroups: RemoteGroupsService,
    private readonly outbox: Outbox<EntityManager>,
  ) {}

  /** A local group by slug or handle, any case; a 404 otherwise. */
  async find(name: string): Promise<GroupRecord> {
    const local = this.urls.localName(name);
    const actor = local ? await this.actors.findLocal(local) : null;
    if (!actor || actor.type !== 'group') throw groupNotFound();
    const group = await this.groups.findOneBy({ actorId: actor.id });
    if (!group) throw groupNotFound();
    return { actor, group };
  }

  /** The settings of the group `actorId`, if it is one. */
  findSettings(actorId: string): Promise<Group | null> {
    return this.groups.findOneBy({ actorId });
  }

  /** `actorId`'s role in the group as an active member; null if none (or no actor). */
  async roleOf(
    groupActorId: string,
    actorId: string | null,
    manager: EntityManager = this.db.manager,
  ): Promise<GroupRole | null> {
    if (!actorId) return null;
    return activeRole(
      await manager.findOneBy(GroupMember, {
        groupActorId,
        memberActorId: actorId,
      }),
    );
  }

  /** `actorId`'s row in the group, whatever its status; null if none. */
  membershipOf(
    groupActorId: string,
    actorId: string,
  ): Promise<GroupMember | null> {
    return this.members.findOneBy({ groupActorId, memberActorId: actorId });
  }

  /** `actorId`'s roles in those of the given actors that are groups it's active in. */
  async rolesOf(
    actorId: string | null,
    groupActorIds: readonly string[],
  ): Promise<Map<string, GroupRole>> {
    if (!actorId || groupActorIds.length === 0) return new Map();
    const rows = await this.members.findBy({
      memberActorId: actorId,
      groupActorId: In([...new Set(groupActorIds)]),
      status: 'active',
    });
    return new Map(rows.map((row) => [row.groupActorId, row.role]));
  }

  /**
   * Creates the group's actor (with its keys), settings, look, and the
   * creator as its owner, in one transaction. A taken slug is a 409.
   */
  async create(user: User, input: CreateGroupInput): Promise<GroupView> {
    // CPU-heavy: before the transaction, so it doesn't hold a connection.
    const keys = await generateActorKeys();
    const actor = await this.db.transaction(async (manager) => {
      const actor = await this.actors.createLocal(
        {
          type: 'group',
          name: input.slug,
          displayName: input.name,
          summary: input.description ?? null,
        },
        { manager, keys },
      );
      await manager.insert(Group, {
        actorId: actor.id,
        topics: input.topics ?? [],
        joinPolicy: input.joinPolicy,
        postPolicy: input.postPolicy,
        rules: input.rules ?? null,
        createdByActorId: user.actorId,
      });
      await manager.insert(ProfileAppearance, {
        actorId: actor.id,
        ...(input.accent && { accent: input.accent }),
        ...(input.coverPattern && { coverPattern: input.coverPattern }),
      });
      await manager.insert(GroupMember, {
        id: newId(),
        groupActorId: actor.id,
        memberActorId: user.actorId,
        role: 'owner',
        status: 'active',
        joinedAt: () => 'now()',
      });
      return actor;
    });
    this.activity.record('group.created', {
      userId: user.id,
      actorId: user.actorId,
      groupId: actor.id,
    });
    return this.view(actor.username!, user);
  }

  /** A group's page as the viewer (null: signed out) sees it. */
  async view(name: string, viewer: Viewer | null): Promise<GroupView> {
    const { actor, group } = await this.find(name);
    const [appearance, membership, counts, posts] = await Promise.all([
      this.appearances.findOneByOrFail({ actorId: actor.id }),
      viewer
        ? this.members.findOneBy({
            groupActorId: actor.id,
            memberActorId: viewer.actorId,
          })
        : null,
      this.memberCounts([actor.id]),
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
      ).getCount(),
    ]);
    const role = activeRole(membership);
    const slug = actor.username!;
    const images = await this.media.images([
      appearance.avatarMediaId,
      appearance.coverMediaId,
    ]);
    return {
      id: actor.id,
      slug,
      handle: this.urls.handle(slug),
      url: actor.uri,
      name: actor.displayName ?? slug,
      description: actor.summary,
      rules: group.rules,
      topics: group.topics,
      joinPolicy: group.joinPolicy,
      postPolicy: group.postPolicy,
      personasAllowed: group.personasAllowed,
      membersWriteAsGroup: group.membersWriteAsGroup,
      membersHidden: group.membersHidden,
      hiddenFromSearch: group.hiddenFromSearch,
      appearance: {
        accent: appearance.accent,
        coverPattern: appearance.coverPattern,
        avatar: images.get(appearance.avatarMediaId ?? '') ?? null,
        cover: images.get(appearance.coverMediaId ?? '') ?? null,
      },
      counts: { members: counts.get(actor.id) ?? 0, posts },
      membership: membership ? membershipView(membership) : null,
      permissions: viewer
        ? {
            edit: await this.authorization.can(
              GroupPolicy,
              'edit',
              viewer,
              role,
            ),
            post: canPostInGroup(role, group.postPolicy),
            writeAsGroup: canWriteAsGroup(role, group.membersWriteAsGroup),
            moderate: await this.authorization.can(
              GroupPolicy,
              'moderate',
              viewer,
              role,
            ),
            seeMembers: await this.authorization.can(
              GroupPolicy,
              'seeMembers',
              viewer,
              role,
              group,
            ),
          }
        : {
            edit: false,
            post: false,
            writeAsGroup: false,
            moderate: false,
            seeMembers: false,
          },
      createdAt: actor.createdAt,
    };
  }

  /** Admins and owners change the group; only the fields sent change. */
  async update(
    user: Viewer,
    name: string,
    input: UpdateGroupInput,
  ): Promise<GroupView> {
    const { actor } = await this.find(name);
    const { name: displayName, description: summary } = input;
    const { topics, joinPolicy, postPolicy, rules } = input;
    const { personasAllowed, membersWriteAsGroup, membersHidden } = input;
    const { hiddenFromSearch } = input;
    const { accent, coverPattern } = input;
    const { avatarMediaId, coverMediaId } = input;
    // What other servers show of it (FederatedActors.document()).
    const shownElsewhere = [
      displayName,
      summary,
      avatarMediaId,
      coverMediaId,
      hiddenFromSearch,
    ].some((value) => value !== undefined);
    await this.db.transaction(async (manager) => {
      await lockGroup(manager, actor.id);
      const role = await this.roleOf(actor.id, user.actorId, manager);
      await this.authorization.authorize(GroupPolicy, 'edit', user, role);
      // Pictures the editing admin uploaded.
      if (avatarMediaId)
        await this.media.claim(
          manager,
          user.actorId,
          [avatarMediaId],
          'avatar',
        );
      if (coverMediaId)
        await this.media.claim(manager, user.actorId, [coverMediaId], 'cover');
      await updateIfAny(
        manager,
        Actor,
        { id: actor.id },
        { displayName, summary },
      );
      await updateIfAny(
        manager,
        Group,
        { actorId: actor.id },
        {
          topics,
          joinPolicy,
          postPolicy,
          rules,
          personasAllowed,
          membersWriteAsGroup,
          membersHidden,
          hiddenFromSearch,
        },
      );
      await updateIfAny(
        manager,
        ProfileAppearance,
        { actorId: actor.id },
        { accent, coverPattern, avatarMediaId, coverMediaId },
      );
      if (shownElsewhere)
        await this.outbox.add(manager, actorUpdated({ actorId: actor.id }));
    });
    if (shownElsewhere) this.outbox.notify();
    this.activity.record('group.updated', {
      userId: user.id ?? undefined,
      actorId: user.actorId,
      groupId: actor.id,
    });
    return this.view(actor.username!, user);
  }

  /**
   * Groups whose name or slug contains `query` (case ignored) and that have
   * `topic`, newest first. Never one hidden from search, even for its
   * members: they have it among theirs (`mine()`).
   */
  async search(
    { query, topic, cursor, limit }: GroupSearch,
    viewer: User | null,
  ): Promise<GroupPage> {
    const builder = this.groups
      .createQueryBuilder('g')
      .innerJoinAndSelect('g.actor', 'actor')
      .where('g.hiddenFromSearch = false');
    if (query) {
      builder.andWhere(
        new Brackets((match) =>
          match
            .where('actor.displayName ILIKE :pattern')
            .orWhere('actor.username ILIKE :pattern'),
        ),
        { pattern: likePattern(query) },
      );
    }
    if (topic) builder.andWhere('g.topics @> ARRAY[:topic]::text[]', { topic });
    if (cursor) builder.andWhere('g.actorId < :cursor', { cursor });
    // One extra row says whether there is a next page.
    const rows = await builder
      .orderBy('g.actorId', 'DESC')
      .limit(limit + 1)
      .getMany();
    const page = rows.slice(0, limit);
    const memberships = viewer
      ? await this.members.findBy({
          memberActorId: viewer.actorId,
          groupActorId: In(page.map((group) => group.actorId)),
        })
      : [];
    return {
      items: await this.summaries(page, memberships),
      nextCursor: rows.length > limit ? page[page.length - 1].actorId : null,
    };
  }

  /** The user's groups, requests or invitations, the latest first. */
  async mine(
    user: User,
    { status, cursor, limit }: MyGroupsQuery,
  ): Promise<GroupPage> {
    const builder = this.members
      .createQueryBuilder('m')
      .where('m.memberActorId = :me', { me: user.actorId })
      .andWhere('m.status = :status', { status });
    if (cursor) builder.andWhere('m.id < :cursor', { cursor });
    const rows = await builder
      .orderBy('m.id', 'DESC')
      .limit(limit + 1)
      .getMany();
    const page = rows.slice(0, limit);
    const groups = await this.groups.find({
      where: { actorId: In(page.map((row) => row.groupActorId)) },
      relations: { actor: true },
    });
    const byId = new Map(groups.map((group) => [group.actorId, group]));
    // The rest are groups of other Pletyvo servers, from their cards here.
    const local = page.filter((row) => byId.has(row.groupActorId));
    const [here, elsewhere] = await Promise.all([
      this.summaries(
        local.map((row) => byId.get(row.groupActorId)!),
        page,
      ),
      this.remoteGroups.summaries(
        page
          .filter((row) => !byId.has(row.groupActorId))
          .map((row) => row.groupActorId),
        page,
      ),
    ]);
    const hereOf = new Map(local.map((row, i) => [row.groupActorId, here[i]]));
    return {
      items: page.flatMap((row) => {
        const summary =
          hereOf.get(row.groupActorId) ?? elsewhere.get(row.groupActorId);
        return summary ? [summary] : [];
      }),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }

  /**
   * The topics groups use most, each with how many groups have it, as
   * counted up to TOPIC_COUNTS_TTL_MS ago.
   */
  async topics({ limit }: TopicsQuery): Promise<TopicList> {
    const now = this.clock.now();
    if (!this.topicCounts || now - this.topicCounts.at >= TOPIC_COUNTS_TTL_MS) {
      // Kept while it runs too, so requests at once share one count.
      const fresh = { at: now, items: this.countTopics() };
      this.topicCounts = fresh;
      // A failed count isn't kept: the next request counts again.
      fresh.items.catch(() => {
        if (this.topicCounts === fresh) this.topicCounts = null;
      });
    }
    return { items: (await this.topicCounts.items).slice(0, limit) };
  }

  /** The MAX_TOPICS_LISTED topics groups use most, groups hidden from search left out. */
  private async countTopics(): Promise<TopicList['items']> {
    const rows: { topic: string; count: number }[] = await this.groups.query(
      `SELECT t.topic, count(*)::int AS count
         FROM "groups" g CROSS JOIN LATERAL unnest(g."topics") AS t(topic)
        WHERE NOT g."hidden_from_search"
        GROUP BY t.topic
        ORDER BY count DESC, t.topic ASC
        LIMIT $1`,
      [MAX_TOPICS_LISTED],
    );
    return rows.map(({ topic, count }) => ({ topic, groups: count }));
  }

  /** Active members per group. */
  private async memberCounts(
    groupActorIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (groupActorIds.length === 0) return new Map();
    const rows = await this.members
      .createQueryBuilder('m')
      .select('m.groupActorId', 'groupActorId')
      .addSelect('count(*)::int', 'count')
      .where('m.groupActorId IN (:...ids)', { ids: groupActorIds })
      .andWhere(`m.status = 'active'`)
      .groupBy('m.groupActorId')
      .getRawMany<{ groupActorId: string; count: number }>();
    return new Map(rows.map((row) => [row.groupActorId, row.count]));
  }

  /** Groups (loaded with their actors) for lists, with the viewer's `memberships` in them. */
  private async summaries(
    groups: Group[],
    memberships: GroupMember[],
  ): Promise<GroupSummary[]> {
    if (groups.length === 0) return [];
    const ids = groups.map((group) => group.actorId);
    const [counts, appearances] = await Promise.all([
      this.memberCounts(ids),
      this.appearances.findBy({ actorId: In(ids) }),
    ]);
    const images = await this.media.images(
      appearances.flatMap((a) => [a.avatarMediaId, a.coverMediaId]),
    );
    const byActor = new Map(appearances.map((a) => [a.actorId, a]));
    const mine = new Map(memberships.map((row) => [row.groupActorId, row]));
    return groups.map(({ actorId, actor, topics, joinPolicy }) => {
      const slug = actor!.username!;
      const membership = mine.get(actorId);
      const appearance = byActor.get(actorId)!;
      return {
        slug,
        handle: this.urls.handle(slug),
        url: actor!.uri,
        name: actor!.displayName ?? slug,
        description: actor!.summary,
        topics,
        joinPolicy,
        avatar: images.get(appearance.avatarMediaId ?? '') ?? null,
        accent: appearance.accent,
        coverPattern: appearance.coverPattern,
        cover: images.get(appearance.coverMediaId ?? '') ?? null,
        counts: { members: counts.get(actorId) ?? 0 },
        membership: membership ? membershipView(membership) : null,
      };
    });
  }
}
