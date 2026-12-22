import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { I18nKey } from '@nestjs/i18n';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { validatePublicUrl } from '@fedify/fedify';
import { isActor } from '@fedify/vocab';
import {
  type DataSource,
  type EntityManager,
  In,
  IsNull,
  LessThan,
  Not,
  Repository,
} from 'typeorm';
import { z } from 'zod';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { type ActivityEvent, ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { newId, newIdAt } from '../common/ids.js';
import type { Viewer } from '../common/viewer.js';
import {
  FEDERATION_SETTINGS,
  FederationService,
  type FederationSettings,
} from '../federation/federation.service.js';
import { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { GroupPeers } from '../federation/group-peers.js';
import { RemoteActors, serverBlocked } from '../federation/remote-actors.js';
import { toRemoteActor } from '../federation/remote-actor.js';
import { RemoteGroupMemberships } from '../federation/remote-group-memberships.js';
import { htmlToPlainText } from '../federation/remote-text.js';
import { SignedFetch } from '../federation/signed-fetch.js';
import { type Address, parseAddress } from '../instance/address.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { MAX_UPLOAD_BYTES } from '../media/media-options.js';
import { removeCopiedPictures } from '../media/media.cleanup.js';
import { MediaService } from '../media/media.service.js';
import type { ImageView } from '../media/media.views.js';
import { deletePost } from '../posts/delete-post.js';
import {
  MAX_COMMENT_LENGTH,
  MAX_POST_LENGTH,
  MAX_POST_MEDIA,
} from '../posts/post-options.js';
import { PostMedia } from '../posts/post-media.entity.js';
import { Post } from '../posts/post.entity.js';
import type { PageQuery } from '../posts/post.schemas.js';
import { renderPlainText } from '../posts/render-post.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import { User } from '../users/user.entity.js';
import { GROUP_EVENTS, type GroupEvent } from './group.events.js';
import {
  type RemoteComment,
  remoteCommentPageSchema,
  remoteCommentSchema,
  type RemoteGroupCard,
  remoteGroupCardSchema,
  type RemoteGroupPost,
  remoteGroupPostPageSchema,
  type RemoteImage,
  type RemoteMembership,
  remoteMembershipSchema,
  remoteMemberPageSchema,
  remoteLikesSchema,
  type RemotePostStates,
  remotePostStatesSchema,
} from './group-members-api.views.js';
import { GroupMember } from './group-member.entity.js';
import type { MembersQuery } from './group.schemas.js';
import type {
  GroupSummary,
  GroupView,
  MemberPage,
  MembershipView,
} from './group.views.js';
import { RemoteGroup } from './remote-group.entity.js';

/** As GroupsService says it (not imported from there: it imports this). */
const groupNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'GROUP_NOT_FOUND',
    'errors.groups.notFound',
  );

/** The most of an answer read: a page of posts with their words. */
const MAX_ANSWER_BYTES = 1024 * 1024;
/** How long a picture of the group's server may take to come. */
const PICTURE_TIMEOUT_MS = 10_000;
/** How long a page waits for its posts' likes and comments: past it, what is kept here shows. */
const STATES_TIMEOUT_MS = 2_000;

/** A post's likes and comments, as its group's server counts them. */
export interface RemotePostState {
  likes: number;
  comments: number;
  liked: boolean;
}

/** The group's server didn't answer, or not with anything usable. */
class Unreachable extends Error {}

/** The time one request here may spend fetching pictures and people from other servers. */
const REQUEST_BUDGET_MS = 8_000;
/** Pictures of one post fetched at once. */
const PICTURES_AT_ONCE = 4;
/** A picture that may still come: its server was silent, busy or out of time. */
const LATER = Symbol('later');
/** People looked up at once, for a list of members. */
const LOOKUPS_AT_ONCE = 5;

/**
 * What is left of a request's time for fetching from other servers: what
 * isn't fetched in it is fetched by a later one (a picture, someone in a
 * list), so a slow server holds no request for long.
 */
class Budget {
  private readonly until = Date.now() + REQUEST_BUDGET_MS;

  left(): number {
    return this.until - Date.now();
  }

  spent(): boolean {
    return this.left() < 250;
  }
}

/** `work` for each of `items`, `atOnce` at a time, in order. */
async function inTurns<T, R>(
  items: T[],
  atOnce: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += atOnce)
    results.push(...(await Promise.all(items.slice(i, i + atOnce).map(work))));
  return results;
}

/**
 * What the group's server answers with an error, and how this server says
 * it to its own person (its own words for the same code).
 */
const RELAYED_ERRORS: Record<string, I18nKey> = {
  GROUP_NOT_FOUND: 'errors.groups.notFound',
  INVITE_ONLY: 'errors.groups.inviteOnly',
  BANNED_FROM_GROUP: 'errors.groups.banned',
  MEMBERSHIP_CHANGED: 'errors.groups.memberChanged',
  MEMBERS_HIDDEN: 'errors.groups.membersHidden',
  POST_NOT_FOUND: 'errors.posts.notFound',
  REMOTE_GROUPS_UNSUPPORTED: 'errors.groups.remoteUnsupported',
  NOT_A_MEMBER: 'errors.groups.notAMember',
  FORBIDDEN: 'errors.http.forbidden',
};

/** A body of JSON, or null when it isn't JSON. */
const jsonOf = (body: Buffer): unknown => {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
};
/** What an error of the API between servers says: its code, when it has one. */
const errorEnvelopeSchema = z.object({ errorCode: z.string() });

/** A time another server gives, never later than now. */
const notLater = (time: Date | null): Date | null =>
  time && new Date(Math.min(time.getTime(), Date.now()));

/**
 * Groups on other Pletyvo servers, for people here (docs/guide/federation.md):
 * what they ask of one goes to its server, signed with their key, through
 * the API between servers (GroupMembersApiController there), and its
 * answer comes back as the app's own views. Its server decides everything;
 * this one keeps what its people need: their copy of their membership
 * (group_members), a small card of the group (remote_groups), and the
 * posts they were shown, kept by uri on the group's wall (as RemotePosts
 * keeps those its server sends), their words read as plain text.
 *
 * While its server is silent, the group shows as last known, saying so
 * (`unreachable`); what would change something there answers 502
 * REMOTE_SERVER_UNREACHABLE.
 */
@Injectable()
export class RemoteGroupsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(GroupMember)
    private readonly members: Repository<GroupMember>,
    @InjectRepository(RemoteGroup)
    private readonly cards: Repository<RemoteGroup>,
    @InjectRepository(Post) private readonly posts: Repository<Post>,
    @InjectRepository(Actor) private readonly actorRows: Repository<Actor>,
    private readonly actors: ActorsService,
    private readonly remoteActors: RemoteActors,
    private readonly federation: FederationService,
    private readonly signed: SignedFetch,
    private readonly peers: GroupPeers,
    private readonly memberships: RemoteGroupMemberships,
    private readonly profiles: ProfilesService,
    private readonly media: MediaService,
    private readonly urls: InstanceUrls,
    private readonly activity: ActivityLog,
    @Inject(FEDERATION_SETTINGS) private readonly settings: FederationSettings,
    private readonly blocks: FederationBlocks,
  ) {}

  /** `name` as the address of a group on another server (`@slug@server`); null for anything else. */
  address(name: string): Address | null {
    const address = parseAddress(name);
    return address && address.host !== this.urls.domain.toLowerCase()
      ? address
      : null;
  }

  /** The group as its server shows it to `viewer`; as last known, saying so, while it is silent. */
  async view(viewer: Viewer, name: string): Promise<GroupView> {
    const group = await this.group(viewer, name);
    try {
      const card = await this.call(
        viewer,
        group,
        'GET',
        `/groups/${this.slugOf(group)}`,
        remoteGroupCardSchema,
      );
      await this.keepMembership(viewer, group, card.membership);
      const kept = await this.keepCard(group, card, new Budget());
      return this.viewOf(group, card, false, await this.pictures(kept));
    } catch (error) {
      if (error instanceof Unreachable) return this.lastKnown(viewer, group);
      if (
        error instanceof AppException &&
        error.errorCode === 'GROUP_NOT_FOUND'
      )
        await this.keepMembership(viewer, group, null);
      throw error;
    }
  }

  /**
   * The posts of its wall its server shows `viewer`, kept here (in its
   * order); `unreachable` when it is silent, for the caller to show what
   * is kept here instead.
   */
  async wall(
    viewer: Viewer,
    name: string,
    { cursor, limit }: PageQuery,
  ): Promise<{
    group: Actor;
    posts: Post[];
    nextCursor: string | null;
    unreachable: boolean;
  }> {
    const group = await this.group(viewer, name);
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set('cursor', cursor);
    try {
      const asked = await this.now();
      const page = await this.call(
        viewer,
        group,
        'GET',
        `/groups/${this.slugOf(group)}/posts?${query}`,
        remoteGroupPostPageSchema,
      );
      const posts: Post[] = [];
      const budget = new Budget();
      for (const item of page.items) {
        const kept = await this.keepPost(group, item, budget, asked);
        if (kept) posts.push(kept);
      }
      return { group, posts, nextCursor: page.nextCursor, unreachable: false };
    } catch (error) {
      if (!(error instanceof Unreachable)) throw error;
      return { group, posts: [], nextCursor: null, unreachable: true };
    }
  }

  async memberList(
    viewer: Viewer,
    name: string,
    { cursor, limit }: Pick<MembersQuery, 'cursor' | 'limit'>,
  ): Promise<MemberPage> {
    const group = await this.group(viewer, name);
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set('cursor', cursor);
    const page = await this.act(viewer, group, () =>
      this.call(
        viewer,
        group,
        'GET',
        `/groups/${this.slugOf(group)}/members?${query}`,
        remoteMemberPageSchema,
      ),
    );
    const actors = new Map<string, Actor>();
    const budget = new Budget();
    await inTurns(page.items, LOOKUPS_AT_ONCE, async (item) => {
      const actor = await this.actorAt(item.actor.uri, budget);
      if (actor) actors.set(item.actor.uri, actor);
    });
    const summaries = await this.profiles.summaries(
      [...actors.values()].map((actor) => actor.id),
    );
    return {
      items: page.items.flatMap((item) => {
        const actor = actors.get(item.actor.uri);
        const summary = actor && summaries.get(actor.id);
        return summary
          ? [
              {
                id: null,
                actor: summary,
                role: item.role,
                status: 'active' as const,
                joinedAt: item.joinedAt,
              },
            ]
          : [];
      }),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * Joins, asks to join or accepts an invitation, through its server.
   * Once a member, the latest of its posts are kept here, so the feed has
   * them before the next one comes.
   */
  async join(viewer: Viewer, name: string): Promise<MembershipView> {
    const group = await this.group(viewer, name);
    const membership = await this.act(viewer, group, () =>
      this.call(
        viewer,
        group,
        'POST',
        `/groups/${this.slugOf(group)}/join`,
        remoteMembershipSchema,
        {},
      ),
    );
    await this.keepMembership(viewer, group, membership);
    this.record(
      membership.status === 'active'
        ? 'group.remote_joined'
        : 'group.remote_join_requested',
      viewer,
      group,
    );
    return membership;
  }

  /** Leaves, takes back a request or turns down an invitation, through its server. */
  async leave(
    viewer: Viewer,
    name: string,
    expect?: 'active' | 'pending' | 'invited',
  ): Promise<void> {
    let group: Actor;
    try {
      group = await this.group(viewer, name);
    } catch (error) {
      // A group its server no longer has for people here (or that takes
      // no group members now): what is kept of it here goes all the same.
      if (
        error instanceof AppException &&
        error.errorCode === 'GROUP_NOT_FOUND' &&
        (await this.dropHere(viewer, name))
      )
        return;
      throw error;
    }
    const query = expect ? `?expect=${expect}` : '';
    await this.act(viewer, group, () =>
      this.call(
        viewer,
        group,
        'POST',
        `/groups/${this.slugOf(group)}/leave${query}`,
        null,
        {},
      ),
    );
    await this.keepMembership(viewer, group, null);
    this.record('group.remote_left', viewer, group);
  }

  /**
   * A request of someone here approved there (RemoteGroupMemberships
   * .accepted()): the group's latest posts are kept for them, as when they
   * join through this server (`keepMembership()`).
   */
  @OnEvent(GROUP_EVENTS.approved, { async: true })
  async approvedThere({ groupId, memberActorId }: GroupEvent): Promise<void> {
    const group = await this.actorRows.findOneBy({ id: groupId });
    if (group?.type !== 'group' || group.domain === null) return;
    const user = await this.db
      .getRepository(User)
      .findOneBy({ actorId: memberActorId });
    if (!user) return;
    await this.wall(
      { id: user.id, actorId: memberActorId },
      `@${group.username}@${group.domain}`,
      { limit: 20 },
    ).catch(() => undefined);
  }

  /** Whether the post (or comment) is on the wall of a group of another server. */
  async onRemoteWall(post: Pick<Post, 'wallActorId'>): Promise<boolean> {
    return this.actorRows.existsBy({
      id: post.wallActorId,
      type: 'group',
      domain: Not(IsNull()),
    });
  }

  /**
   * The likes and comments of those of `posts` on walls of groups of other
   * servers, as their servers count them for `viewer`: one request per
   * server, within STATES_TIMEOUT_MS. A server silent by then is left out:
   * what is kept here shows for its posts.
   */
  async states(
    viewer: Viewer | null,
    posts: Post[],
  ): Promise<Map<string, RemotePostState>> {
    const found = new Map<string, RemotePostState>();
    if (!viewer?.id || posts.length === 0) return found;
    const walls = await this.actorRows.findBy({
      id: In([...new Set(posts.map((post) => post.wallActorId))]),
      type: 'group',
      domain: Not(IsNull()),
    });
    if (walls.length === 0) return found;
    const wallOf = new Map(walls.map((wall) => [wall.id, wall]));
    const byServer = new Map<string, { group: Actor; posts: Post[] }>();
    for (const post of posts) {
      const group = wallOf.get(post.wallActorId);
      if (!group) continue;
      const server = new URL(group.uri).origin;
      const entry = byServer.get(server) ?? { group, posts: [] };
      entry.posts.push(post);
      byServer.set(server, entry);
    }
    await Promise.all(
      [...byServer.values()].map(async ({ group, posts: theirs }) => {
        try {
          const answer: RemotePostStates = await this.call(
            viewer,
            group,
            'POST',
            '/posts/state',
            remotePostStatesSchema,
            { uris: theirs.slice(0, 50).map((post) => post.uri) },
            STATES_TIMEOUT_MS,
          );
          const byUri = new Map(theirs.map((post) => [post.uri, post.id]));
          for (const item of answer.items) {
            const id = byUri.get(item.uri);
            if (id)
              found.set(id, {
                likes: item.likes,
                comments: item.comments,
                liked: item.liked,
              });
          }
          // Left out though kept here for members: the person may be no
          // longer one there (a Remove that never came). Their membership
          // is read again, in the background.
          const answered = new Set(answer.items.map((item) => item.uri));
          const doubtful = new Set(
            theirs
              .slice(0, 50)
              .filter(
                (post) =>
                  post.visibility === 'followers' && !answered.has(post.uri),
              )
              .map((post) => post.wallActorId),
          );
          for (const groupId of doubtful)
            void this.recheck(viewer, wallOf.get(groupId)!);
        } catch {
          // Silent, or saying no: what is kept here shows.
        }
      }),
    );
    return found;
  }

  /**
   * Reads `viewer`'s membership of `group` there again and keeps it as its
   * server says, while their copy here says they are a member; as it was
   * when that server is silent.
   */
  private async recheck(viewer: Viewer, group: Actor): Promise<void> {
    try {
      const own = await this.members.existsBy({
        groupActorId: group.id,
        memberActorId: viewer.actorId,
        status: 'active',
      });
      if (!own) return;
      const card = await this.call(
        viewer,
        group,
        'GET',
        `/groups/${this.slugOf(group)}`,
        remoteGroupCardSchema,
      );
      // Never one made anew: a Remove may have come while it was asked.
      await this.keepMembership(viewer, group, card.membership, {
        anew: false,
      });
    } catch (error) {
      // No such group there now: as when the person opens it. Silent, or
      // anything else: as it was.
      if (
        error instanceof AppException &&
        error.errorCode === 'GROUP_NOT_FOUND'
      )
        await this.keepMembership(viewer, group, null).catch(() => undefined);
    }
  }

  /** Likes or unlikes the post (or comment) on its group's server: nothing is kept here. */
  async like(
    viewer: Viewer,
    post: Post,
    liked: boolean,
  ): Promise<{ count: number; liked: boolean }> {
    const group = await this.wallOf(post);
    const answer = await this.act(viewer, group, () =>
      this.call(
        viewer,
        group,
        liked ? 'PUT' : 'DELETE',
        `/posts/like?uri=${encodeURIComponent(post.uri)}`,
        remoteLikesSchema,
      ),
    );
    return { count: answer.likes, liked: answer.liked };
  }

  /**
   * The comments under the post, as its group's server shows them to
   * `viewer`, kept here by uri (for their ids here), each with its likes
   * as that server counts them.
   */
  async comments(
    viewer: Viewer,
    post: Post,
    { cursor, limit }: PageQuery,
  ): Promise<{
    comments: Post[];
    likes: Map<string, { count: number; liked: boolean }>;
    nextCursor: string | null;
  }> {
    const group = await this.wallOf(post);
    const query = new URLSearchParams({
      uri: post.uri,
      limit: String(limit),
    });
    if (cursor) query.set('cursor', cursor);
    const asked = await this.now();
    const page = await this.act(viewer, group, () =>
      this.call(
        viewer,
        group,
        'GET',
        `/posts/comments?${query}`,
        remoteCommentPageSchema,
      ),
    );
    const comments: Post[] = [];
    const likes = new Map<string, { count: number; liked: boolean }>();
    const budget = new Budget();
    for (const item of page.items) {
      const kept = await this.keepComment(post, item, budget, { asked });
      if (!kept) continue;
      comments.push(kept);
      likes.set(kept.id, { count: item.likes, liked: item.liked });
    }
    return { comments, likes, nextCursor: page.nextCursor };
  }

  /** Comments on the post on its group's server; the comment, kept here. */
  async comment(viewer: Viewer, post: Post, content: string): Promise<Post> {
    const group = await this.wallOf(post);
    const made = await this.act(viewer, group, () =>
      this.call(viewer, group, 'POST', '/posts/comments', remoteCommentSchema, {
        uri: post.uri,
        content,
      }),
    );
    const kept = await this.keepComment(post, made, new Budget(), {
      relayedFor: viewer.actorId,
    });
    if (!kept) throw this.unreachable(group);
    return kept;
  }

  /** Deletes the comment on its group's server, then here. */
  async deleteComment(viewer: Viewer, comment: Post): Promise<void> {
    const group = await this.wallOf(comment);
    await this.act(viewer, group, () =>
      this.call(
        viewer,
        group,
        'DELETE',
        `/comments?uri=${encodeURIComponent(comment.uri)}`,
        null,
      ),
    );
    await this.db.transaction((manager) => deletePost(manager, comment));
  }

  /** Deletes `viewer`'s copy of their membership in the group `name` names; whether there was one. */
  private async dropHere(viewer: Viewer, name: string): Promise<boolean> {
    const address = this.address(name);
    const group =
      address && (await this.remoteActors.known(address.name, address.host));
    if (!group) return false;
    await this.keepMembership(viewer, group, null);
    return true;
  }

  /** Cards of groups on other servers, among `groupActorIds`, for lists of groups (GroupsService.mine()). */
  async summaries(
    groupActorIds: readonly string[],
    memberships: GroupMember[],
  ): Promise<Map<string, GroupSummary>> {
    if (groupActorIds.length === 0) return new Map();
    const [actors, cards] = await Promise.all([
      this.actorRows.findBy({ id: In([...groupActorIds]) }),
      this.cards.findBy({ actorId: In([...groupActorIds]) }),
    ]);
    const cardOf = new Map(cards.map((card) => [card.actorId, card]));
    const images = await this.media.images(
      cards.flatMap((card) => [card.avatarMediaId, card.coverMediaId]),
    );
    const mine = new Map(memberships.map((row) => [row.groupActorId, row]));
    const found = new Map<string, GroupSummary>();
    for (const actor of actors) {
      if (actor.domain === null || actor.type !== 'group') continue;
      const card = cardOf.get(actor.id);
      const row = mine.get(actor.id);
      const handle = `@${actor.username}@${actor.domain}`;
      found.set(actor.id, {
        slug: handle,
        handle,
        url: actor.uri,
        name: actor.displayName ?? actor.username ?? handle,
        description: actor.summary,
        topics: card?.topics ?? [],
        // Before its card is read: invited, or asked to join, it was.
        joinPolicy: card?.joinPolicy ?? 'invite',
        avatar: images.get(card?.avatarMediaId ?? '') ?? null,
        accent: card?.accent ?? 'sand',
        coverPattern: card?.coverPattern ?? 'weave',
        cover: images.get(card?.coverMediaId ?? '') ?? null,
        counts: { members: card?.members ?? 0 },
        membership: row
          ? { role: row.role, status: row.status, joinedAt: row.joinedAt }
          : null,
      });
    }
    return found;
  }

  /**
   * The group `name` names: known here, or looked up on its server; a 404
   * for a server that takes no group members, and for whoever isn't
   * signed in here (only they can be asked for).
   */
  private async group(viewer: Viewer | null, name: string): Promise<Actor> {
    const address = this.address(name);
    if (!address || !viewer?.id) throw groupNotFound();
    // Blocked: neither asked nor used, known here or not.
    if (await this.blocks.isBlocked(address.host)) throw serverBlocked();
    // A server that says it takes no group members has none for people
    // here; a silent one is asked all the same (its silence shows then).
    if ((await this.peers.status(address.host)) === 'no') throw groupNotFound();
    let actor = await this.remoteActors.known(address.name, address.host);
    if (actor?.type !== 'group') {
      const user = { id: viewer.id, actorId: viewer.actorId };
      try {
        actor = await this.remoteActors.resolve(
          user as Parameters<RemoteActors['resolve']>[0],
          address.name,
          address.host,
        );
      } catch (error) {
        if (error instanceof AppException && error.getStatus() === 404)
          throw groupNotFound();
        throw error;
      }
    }
    if (actor.type !== 'group') throw groupNotFound();
    return actor;
  }

  /** The group whose wall the post is on. */
  private async wallOf(post: Pick<Post, 'wallActorId'>): Promise<Actor> {
    const group = await this.actorRows.findOneBy({ id: post.wallActorId });
    if (!group || group.type !== 'group' || group.domain === null)
      throw groupNotFound();
    return group;
  }

  /**
   * Keeps a comment under the post here, by uri, its words read as plain
   * text. By someone here only when this server relayed it for them
   * (`relayedFor`, their actor): the group's server names nobody here as
   * the author of anything else. One forgotten with its post for members
   * comes back with it, unless it was deleted after its page was `asked`
   * for (its server's deletion came meanwhile); a later edit here stays.
   */
  private async keepComment(
    post: Post,
    item: RemoteComment,
    budget: Budget,
    { relayedFor, asked }: { relayedFor?: string; asked?: Date } = {},
  ): Promise<Post | null> {
    // A comment kept on the group's server (whoever wrote it).
    const group = await this.wallOf(post);
    if (!this.ofServer(group, item.uri)) return null;
    const text = htmlToPlainText(item.contentHtml, MAX_COMMENT_LENGTH);
    const html = renderPlainText(text);
    const known = await this.posts.findOneBy({ uri: item.uri });
    if (known) {
      if (
        known.replyToPostId !== post.id ||
        known.wallActorId !== post.wallActorId
      )
        return null;
      // Forgotten with its post: back with it.
      if (known.deletedAt) {
        if (post.visibility !== 'followers' || !asked) return null;
        const { affected } = await this.posts.update(
          { id: known.id, deletedAt: LessThan(asked) },
          {
            deletedAt: null,
            contentSource: text,
            contentHtml: html,
            editedAt: notLater(item.editedAt),
          },
        );
        if (!affected) return null;
        return this.refreshContent(
          await this.posts.findOneByOrFail({ id: known.id }),
          item,
          budget,
        );
      }
      return this.refreshContent(known, item, budget, text, html);
    }
    const author = await this.actorAt(item.author.uri, budget);
    if (!author || (author.domain === null && author.id !== relayedFor))
      return null;
    await this.posts
      .createQueryBuilder()
      .insert()
      .into(Post)
      .values({
        id: newIdAt(item.createdAt),
        uri: item.uri,
        authorActorId: author.id,
        wallActorId: post.wallActorId,
        visibility: post.visibility,
        replyToPostId: post.id,
        contentSource: text,
        contentHtml: html,
        createdAt: () => 'LEAST(CAST(:published AS timestamptz), now())',
        editedAt: notLater(item.editedAt),
      })
      .setParameter('published', item.createdAt)
      .orIgnore()
      .execute();
    const saved = await this.posts.findOneBy({ uri: item.uri });
    return saved && saved.replyToPostId === post.id
      ? this.refreshContent(saved, item, budget)
      : null;
  }

  /** Whether `uri` is an address of the group's own server. */
  private ofServer(group: Actor, uri: string): boolean {
    try {
      return new URL(uri).origin === new URL(group.uri).origin;
    } catch {
      return false;
    }
  }

  private slugOf(group: Actor): string {
    return encodeURIComponent(group.username!);
  }

  /**
   * Runs what asks or changes something there; its silence is a 502. When
   * its server says the person is no longer in the group (or there is no
   * group), their copy here goes; when a post is gone for them, their
   * membership is read again.
   */
  private async act<T>(
    viewer: Viewer,
    group: Actor,
    work: () => Promise<T>,
  ): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Unreachable) throw this.unreachable(group);
      if (error instanceof AppException) {
        if (['NOT_A_MEMBER', 'GROUP_NOT_FOUND'].includes(error.errorCode))
          await this.keepMembership(viewer, group, null);
        else if (error.errorCode === 'POST_NOT_FOUND')
          await this.call(
            viewer,
            group,
            'GET',
            `/groups/${this.slugOf(group)}`,
            remoteGroupCardSchema,
          )
            .then((card) => this.keepMembership(viewer, group, card.membership))
            .catch(() => undefined);
      }
      throw error;
    }
  }

  private unreachable(group: Actor): AppException {
    return new AppException(
      HttpStatus.BAD_GATEWAY,
      'REMOTE_SERVER_UNREACHABLE',
      'errors.groups.remoteUnreachable',
      { server: group.domain },
    );
  }

  /**
   * A signed request of the API between servers, in `viewer`'s name; the
   * answer read with `schema` (none for a 204). Its errors come back as
   * this server's for the same code; silence, a failure there or an answer
   * that isn't what the schema says, as Unreachable.
   */
  private async call<S extends z.ZodType>(
    viewer: Viewer,
    group: Actor,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    schema: S | null,
    body?: object,
    timeoutMs?: number,
  ): Promise<z.infer<S>> {
    const as = await this.actors.findById(viewer.actorId);
    if (!as) throw groupNotFound();
    const url = new URL(`/group-members-api${path}`, group.uri);
    let answer: { status: number; body: Buffer };
    try {
      answer =
        method === 'GET'
          ? await this.signed.get(as, url, {
              accept: 'application/json',
              maxBytes: MAX_ANSWER_BYTES,
              errorBodies: true,
              timeoutMs,
            })
          : await this.signed.send(as, url, {
              method,
              body,
              maxBytes: MAX_ANSWER_BYTES,
              errorBodies: true,
              timeoutMs,
            });
    } catch {
      throw new Unreachable();
    }
    if (answer.status >= 200 && answer.status < 300) {
      if (!schema) return undefined as z.infer<S>;
      const parsed = schema.safeParse(jsonOf(answer.body));
      if (!parsed.success) throw new Unreachable();
      return parsed.data;
    }
    const errorCode = errorEnvelopeSchema.safeParse(jsonOf(answer.body)).data
      ?.errorCode;
    // Its own key only: not one of every object's (`constructor`, ...).
    const key =
      errorCode && Object.hasOwn(RELAYED_ERRORS, errorCode)
        ? RELAYED_ERRORS[errorCode]
        : null;
    if (errorCode && key && answer.status >= 400 && answer.status < 500)
      throw new AppException(answer.status, errorCode, key);
    // Anything else (a 404 without its error, from a proxy in front of
    // it) says nothing about the group: silence.
    throw new Unreachable();
  }

  /** The group as last known here, saying its server is silent; 502 when nothing is known. */
  private async lastKnown(viewer: Viewer, group: Actor): Promise<GroupView> {
    const card = await this.cards.findOneBy({ actorId: group.id });
    if (!card) throw this.unreachable(group);
    const row = await this.members.findOneBy({
      groupActorId: group.id,
      memberActorId: viewer.actorId,
    });
    const handle = `@${group.username}@${group.domain}`;
    const pictures = await this.pictures(card);
    return this.viewOf(
      group,
      {
        slug: group.username!,
        handle,
        uri: group.uri,
        name: group.displayName ?? handle,
        description: group.summary,
        rules: card.rules,
        topics: card.topics,
        joinPolicy: card.joinPolicy,
        postPolicy: card.postPolicy,
        accent: card.accent,
        coverPattern: card.coverPattern,
        avatar: null,
        cover: null,
        counts: { members: card.members, posts: 0 },
        membership: row
          ? { role: row.role, status: row.status, joinedAt: row.joinedAt }
          : null,
        permissions: { comment: false, seeMembers: false },
      },
      true,
      pictures,
    );
  }

  /** The copies of a card's avatar and cover, as the app shows pictures. */
  private async pictures(
    card: Pick<RemoteGroup, 'avatarMediaId' | 'coverMediaId'> | null,
  ): Promise<{ avatar: ImageView | null; cover: ImageView | null }> {
    if (!card) return { avatar: null, cover: null };
    const images = await this.media.images([
      card.avatarMediaId,
      card.coverMediaId,
    ]);
    return {
      avatar: images.get(card.avatarMediaId ?? '') ?? null,
      cover: images.get(card.coverMediaId ?? '') ?? null,
    };
  }

  private viewOf(
    group: Actor,
    card: RemoteGroupCard,
    unreachable: boolean,
    pictures: { avatar: ImageView | null; cover: ImageView | null },
  ): GroupView {
    return {
      id: group.id,
      // Its address is its name here: `/g/@slug@server`, from what is
      // known of its actor, whatever its server says.
      slug: `@${group.username}@${group.domain}`,
      handle: `@${group.username}@${group.domain}`,
      url: group.uri,
      name: card.name,
      description: card.description,
      rules: card.rules,
      topics: card.topics,
      joinPolicy: card.joinPolicy,
      postPolicy: card.postPolicy,
      personasAllowed: false,
      membersWriteAsGroup: false,
      membersHidden: !card.permissions.seeMembers,
      hiddenFromSearch: false,
      appearance: {
        accent: card.accent,
        coverPattern: card.coverPattern,
        ...pictures,
      },
      counts: card.counts,
      membership: card.membership,
      permissions: {
        edit: false,
        post: false,
        writeAsGroup: false,
        moderate: false,
        seeMembers: card.permissions.seeMembers,
      },
      createdAt: group.createdAt,
      ...(unreachable ? { unreachable: true } : {}),
    };
  }

  /**
   * Keeps `viewer`'s copy of their membership as its server says it is:
   * none (and the group's posts for members go, once nobody here is one),
   * or its status and role. Once it becomes active, the latest posts are
   * kept here. Without `anew`, a copy that is gone stays gone.
   */
  private async keepMembership(
    viewer: Viewer,
    group: Actor,
    membership: RemoteMembership | null,
    { anew = true }: { anew?: boolean } = {},
  ): Promise<void> {
    const own = { groupActorId: group.id, memberActorId: viewer.actorId };
    const before = await this.members.findOneBy(own);
    // None, or a ban (not kept: its server answers it whenever asked).
    if (!membership || membership.status === 'banned') {
      if (before) {
        await this.members.delete({ id: before.id });
        await this.memberships.dropped(before);
      }
      return;
    }
    // Kept as a member whatever its server says: a role above it would
    // give powers over what this server keeps (deleting its copies).
    if (before) {
      await this.members.update(
        { id: before.id },
        {
          status: membership.status,
          role: 'member',
          joinedAt:
            membership.status === 'active'
              ? (membership.joinedAt ?? before.joinedAt ?? new Date())
              : null,
        },
      );
      // No longer a member (only asking, or invited again): their access
      // goes as if the row had, and the posts for members once nobody here
      // is one; the new row stays.
      if (before.status === 'active' && membership.status !== 'active')
        await this.memberships.dropped(before);
    } else {
      // Gone meanwhile, when it is only read again (`anew` false).
      if (!anew) return;
      await this.members
        .createQueryBuilder()
        .insert()
        .values({
          id: newId(),
          ...own,
          role: 'member',
          status: membership.status,
          joinedAt:
            membership.status === 'active'
              ? (membership.joinedAt ?? new Date())
              : null,
        })
        .orIgnore()
        .execute();
    }
    if (membership.status === 'active' && before?.status !== 'active')
      await this.wall(viewer, `@${group.username}@${group.domain}`, {
        limit: 20,
      }).catch(() => undefined);
  }

  /**
   * Keeps the group's card while someone here is in touch with it (its
   * avatar and cover copied here when they changed there); forgets it
   * otherwise. The card kept, or null.
   */
  private async keepCard(
    group: Actor,
    card: RemoteGroupCard,
    budget: Budget,
  ): Promise<RemoteGroup | null> {
    await this.actorRows.update(
      { id: group.id },
      { displayName: card.name, summary: card.description },
    );
    if (!(await this.members.existsBy({ groupActorId: group.id }))) {
      await this.cards.delete({ actorId: group.id });
      return null;
    }
    const before = await this.cards.findOneBy({ actorId: group.id });
    const copy = async (
      picture: RemoteImage | null,
      source: string | null | undefined,
      mediaId: string | null | undefined,
      kind: 'avatar' | 'cover',
    ) => {
      if (!picture) return { id: null, source: null };
      if (picture.url === source) return { id: mediaId ?? null, source };
      const copied = await this.copyPicture(group, picture, kind, budget);
      const id = typeof copied === 'string' ? copied : null;
      return { id, source: id ? picture.url : null };
    };
    const [avatar, cover] = await Promise.all([
      copy(card.avatar, before?.avatarSource, before?.avatarMediaId, 'avatar'),
      copy(card.cover, before?.coverSource, before?.coverMediaId, 'cover'),
    ]);
    await this.cards.upsert(
      {
        actorId: group.id,
        rules: card.rules,
        topics: card.topics,
        joinPolicy: card.joinPolicy,
        postPolicy: card.postPolicy,
        accent: card.accent,
        coverPattern: card.coverPattern,
        avatarMediaId: avatar.id,
        avatarSource: avatar.source,
        coverMediaId: cover.id,
        coverSource: cover.source,
        members: card.counts.members,
        refreshedAt: new Date(),
      },
      ['actorId'],
    );
    return this.cards.findOneBy({ actorId: group.id });
  }

  /**
   * A copy here of a picture of the group's server (its id), so the
   * browser never asks there: fetched with the care federation takes (https
   * unless allowed, no private address unless allowed, no redirect, within
   * the upload limit and a time limit), then processed as an upload. LATER
   * when it may still come (silence, a server error, too many requests, the
   * time spent); null when it can't be had.
   */
  private async copyPicture(
    owner: Actor,
    picture: RemoteImage,
    kind: 'avatar' | 'cover' | 'post_image',
    budget: Budget,
  ): Promise<string | null | typeof LATER> {
    if (budget.spent()) return LATER;
    let url: URL;
    try {
      url = new URL(picture.url);
      if (url.protocol !== 'https:' && !this.settings.allowInsecure)
        return null;
      if (!this.settings.allowPrivateAddress) await validatePublicUrl(url.href);
    } catch {
      return null;
    }
    const chunks: Uint8Array[] = [];
    try {
      const response = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(
          Math.min(PICTURE_TIMEOUT_MS, budget.left()),
        ),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        const forNow =
          response.status === 408 ||
          response.status === 429 ||
          response.status >= 500;
        return forNow ? LATER : null;
      }
      let size = 0;
      for await (const chunk of response.body ?? []) {
        size += chunk.byteLength;
        if (size > MAX_UPLOAD_BYTES) return null;
        chunks.push(chunk);
      }
    } catch {
      return LATER;
    }
    try {
      return await this.media.store(
        owner.id,
        Buffer.concat(chunks),
        kind,
        picture.alt,
      );
    } catch {
      return null;
    }
  }

  /**
   * Keeps a post of the group's wall here, by uri, as RemotePosts keeps
   * those its server sends: its words read as plain text (its HTML is not
   * trusted), dated when it says it was written but never later than now.
   * One for members only while someone here is one. Null when its author
   * can't be read.
   */
  private async keepPost(
    group: Actor,
    item: RemoteGroupPost,
    budget: Budget,
    asked: Date,
  ): Promise<Post | null> {
    // Only a post of the group's own server, written there (phase 1: its
    // people write there): never one of this server or a third one.
    if (
      !this.ofServer(group, item.uri) ||
      !this.ofServer(group, item.author.uri)
    )
      return null;
    const text = htmlToPlainText(item.contentHtml, MAX_POST_LENGTH);
    const html = renderPlainText(text);
    const known = await this.posts.findOneBy({ uri: item.uri });
    if (known) {
      // Kept for this group's wall alone: a post, never a comment.
      if (known.replyToPostId !== null) return null;
      if (
        known.wallActorId !== group.id &&
        !(await this.moveToWall(group, known, item))
      )
        return null;
      // Forgotten when nobody here was a member (RemoteGroupMemberships
      // .forget()): back, as its server shows it now.
      if (known.deletedAt)
        return this.revive(group, known, item, text, html, budget, asked);
      return this.refreshContent(known, item, budget, text, html);
    }
    const author = await this.actorAt(item.author.uri, budget);
    if (!author) return null;
    const visibility =
      item.visibility === 'members' ? 'followers' : item.visibility;
    const insert = (manager: EntityManager) =>
      manager
        .createQueryBuilder()
        .insert()
        .into(Post)
        .values({
          // Where it was written among the rest, not when it came.
          id: newIdAt(item.createdAt),
          uri: item.uri,
          authorActorId: author.id,
          wallActorId: group.id,
          visibility,
          replyToPostId: null,
          contentSource: text,
          contentHtml: html,
          createdAt: () => 'LEAST(CAST(:published AS timestamptz), now())',
          editedAt: notLater(item.editedAt),
        })
        .setParameter('published', item.createdAt)
        .orIgnore()
        .returning('id')
        .execute();
    // Whether this request stored it (one at the same time found it stored).
    let stored: boolean;
    if (visibility === 'followers') {
      const kept = await this.db.transaction(async (manager) => {
        await manager.query('SELECT id FROM actors WHERE id = $1 FOR SHARE', [
          group.id,
        ]);
        if (
          !(await manager.existsBy(GroupMember, {
            groupActorId: group.id,
            status: 'active',
          }))
        )
          return null;
        return (await insert(manager)).raw.length > 0;
      });
      if (kept === null) return null;
      stored = kept;
    } else {
      stored = (await insert(this.db.manager)).raw.length > 0;
    }
    const post = await this.posts.findOneBy({ uri: item.uri });
    if (post && stored)
      await this.keepPictures(post, author, item.media, budget);
    return post;
  }

  /**
   * A post forgotten here (deleted when nobody here was a member: one for
   * members) brought back as its server shows it: words, pictures, its
   * place. Only while someone here is a member, and only when it was
   * forgotten before its page was `asked` for: deleted since, its server's
   * deletion came meanwhile. Null when it can't be.
   */
  private async revive(
    group: Actor,
    known: Post,
    item: RemoteGroupPost,
    text: string,
    html: string,
    budget: Budget,
    asked: Date,
  ): Promise<Post | null> {
    if (known.visibility !== 'followers') return null;
    const revived = await this.db.transaction(async (manager) => {
      if (known.visibility === 'followers') {
        await manager.query('SELECT id FROM actors WHERE id = $1 FOR SHARE', [
          group.id,
        ]);
        if (
          !(await manager.existsBy(GroupMember, {
            groupActorId: group.id,
            status: 'active',
          }))
        )
          return false;
      }
      const { affected } = await manager.update(
        Post,
        { id: known.id, deletedAt: LessThan(asked) },
        {
          deletedAt: null,
          contentSource: text,
          contentHtml: html,
          editedAt: notLater(item.editedAt),
        },
      );
      return !!affected;
    });
    if (!revived) return null;
    const post = await this.posts.findOneByOrFail({ id: known.id });
    const author = await this.actorRows.findOneBy({ id: post.authorActorId });
    if (author) await this.keepPictures(post, author, item.media, budget);
    return post;
  }

  /** The database's time: what a copy changed since is newer than an answer asked for then. */
  private async now(): Promise<Date> {
    const [{ now }] = (await this.db.query('SELECT now() AS now')) as {
      now: Date;
    }[];
    return now;
  }

  /**
   * A newer revision can remove a picture without changing the text.
   * Keep later Updates and retry missing pictures only for the current revision.
   */
  private async refreshContent(
    known: Post,
    item: RemoteComment | RemoteGroupPost,
    budget: Budget,
    text = known.contentSource,
    html = known.contentHtml,
  ) {
    const { editedAt, media } = item;
    if (known.editedAt && (!editedAt || editedAt < known.editedAt))
      return known;
    if (
      known.contentSource !== text ||
      (editedAt && (!known.editedAt || editedAt > known.editedAt))
    ) {
      await this.db.transaction(async (manager) => {
        const query = manager
          .getRepository(Post)
          .createQueryBuilder()
          .update(Post)
          .set({
            contentSource: text,
            contentHtml: html,
            editedAt: notLater(editedAt),
          })
          .where({ id: known.id, deletedAt: IsNull() });
        if (editedAt)
          query.andWhere(
            '(edited_at IS NULL OR edited_at < LEAST(CAST(:edited AS timestamptz), now()))',
            { edited: editedAt },
          );
        else query.andWhere('edited_at IS NULL');
        const result = await query.execute();
        if (result.affected && !media.length)
          await removeCopiedPictures(manager, known.id);
      });
      known = await this.posts.findOneByOrFail({ id: known.id });
    }
    if (
      media.length &&
      !known.deletedAt &&
      !(known.editedAt && (!editedAt || editedAt < known.editedAt)) &&
      !(await this.db.manager.existsBy(PostMedia, { postId: known.id }))
    ) {
      const author = await this.actorRows.findOneBy({
        id: known.authorActorId,
      });
      if (author) await this.keepPictures(known, author, media, budget);
    }
    return known;
  }

  /**
   * A public post of the group's wall kept here on its author's own wall,
   * before anyone here was a member (RemotePosts, for someone who follows
   * them), moved onto the group's: its server lists it there. Whether it
   * is on the group's wall now.
   */
  private async moveToWall(
    group: Actor,
    known: Post,
    item: RemoteGroupPost,
  ): Promise<boolean> {
    if (
      known.wallActorId !== known.authorActorId ||
      known.visibility !== 'public' ||
      item.visibility !== 'public'
    )
      return false;
    const author = await this.actorRows.findOneBy({ uri: item.author.uri });
    if (author?.id !== known.authorActorId) return false;
    const { affected } = await this.posts.update(
      { id: known.id, wallActorId: known.authorActorId },
      { wallActorId: group.id },
    );
    if (!affected) return false;
    known.wallActorId = group.id;
    return true;
  }

  /**
   * Copies a kept post's pictures here, in order, as its own (post_media),
   * unless it has some already: all of them at once, or none while one may
   * still come (LATER: the next request copies them again), leaving out
   * those that can't be had. Once, however many requests copy them at the
   * same time: the first to write them wins. What isn't written is left
   * unattached, for the media cleanup.
   */
  private async keepPictures(
    post: Post,
    author: Actor,
    pictures: RemoteImage[],
    budget: Budget,
  ): Promise<void> {
    const copied = await inTurns(
      pictures.slice(0, MAX_POST_MEDIA),
      PICTURES_AT_ONCE,
      (picture) => this.copyPicture(author, picture, 'post_image', budget),
    );
    if (copied.includes(LATER)) return;
    const ids = copied.filter((id) => typeof id === 'string');
    if (ids.length === 0) return;
    await this.db.transaction(async (manager) => {
      // Held until written, so of two requests the second finds them.
      const current = await manager.findOne(Post, {
        where: { id: post.id, deletedAt: IsNull() },
        lock: { mode: 'for_no_key_update' },
      });
      if (!current || current.editedAt?.getTime() !== post.editedAt?.getTime())
        return;
      if (await manager.existsBy(PostMedia, { postId: post.id })) return;
      await manager.insert(
        PostMedia,
        ids.map((mediaId, position) => ({
          postId: post.id,
          mediaId,
          position,
        })),
      );
    });
  }

  /**
   * The actor at `uri`: known here, or read from its server and kept. None
   * on a blocked server, even one known here: the group's server may pass
   * on what they write, and nothing new of theirs comes in.
   */
  private async actorAt(uri: string, budget: Budget): Promise<Actor | null> {
    if (await this.blocks.isBlockedUrl(uri)) return null;
    // Someone here (a comment of theirs, relayed back), or known already.
    const known =
      (await this.actorRows.findOneBy({ uri })) ??
      (await this.actors.findRemote(uri));
    if (known) return known;
    if (budget.spent()) return null;
    try {
      const ctx = this.federation.context();
      let timer: NodeJS.Timeout | undefined;
      const object = await Promise.race([
        ctx.lookupObject(uri),
        new Promise<null>((resolve) => {
          timer = setTimeout(resolve, budget.left(), null);
        }),
      ]).finally(() => clearTimeout(timer));
      if (!isActor(object)) return null;
      const input = await toRemoteActor(
        object,
        ctx.documentLoader,
        this.settings.allowInsecure,
      );
      if (!input || input.domain === this.urls.domain) return null;
      return await this.actors.upsertRemote(input);
    } catch {
      return null;
    }
  }

  private record(event: ActivityEvent, viewer: Viewer, group: Actor): void {
    this.activity.record(event, {
      userId: viewer.id ?? undefined,
      actorId: viewer.actorId,
      groupId: group.id,
    });
  }
}
