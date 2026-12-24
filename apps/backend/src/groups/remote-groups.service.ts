import { HttpStatus, Injectable } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import type { I18nKey } from '@nestjs/i18n';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  type DataSource,
  In,
  IsNull,
  LessThan,
  Not,
  Repository,
} from 'typeorm';
import { z } from 'zod';
import { Actor } from '../actors/actor.entity.js';
import { type ActivityEvent, ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { isReactionEmoji } from '../common/emoji.js';
import { newIdAt } from '../common/ids.js';
import type { Viewer } from '../common/viewer.js';
import { BetweenServers, Unreachable } from '../federation/between-servers.js';
import { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { GroupPeers, type PeerStatus } from '../federation/group-peers.js';
import { Budget, databaseNow, inTurns } from '../federation/relay-budget.js';
import { MembershipCopies } from '../federation/membership-copies.js';
import { RemoteActors, serverBlocked } from '../federation/remote-actors.js';
import { RemoteGroupMemberships } from '../federation/remote-group-memberships.js';
import { RemotePictures } from '../federation/remote-pictures.js';
import { htmlToPlainText } from '../federation/remote-text.js';
import {
  notLater,
  ofServer,
  type OwnAttachments,
  RemoteWallPosts,
} from '../federation/remote-wall-posts.js';
import { type Address, parseAddress } from '../instance/address.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { MediaService } from '../media/media.service.js';
import type { ImageView } from '../media/media.views.js';
import { deletePost } from '../posts/delete-post.js';
import { MAX_COMMENT_LENGTH } from '../posts/post-options.js';
import { PostLike } from '../posts/post-like.entity.js';
import { PostReaction } from '../posts/post-reaction.entity.js';
import { reactionsOfMany, reactorsOf } from '../posts/post-reactions.js';
import {
  type CommentView,
  MAX_REACTION_KINDS,
  type ReactionsView,
  type ReactorPage,
} from '../posts/post.views.js';
import { Post } from '../posts/post.entity.js';
import type { PageQuery } from '../posts/post.schemas.js';
import { whereShownElsewhere } from '../posts/post-visibility.js';
import { renderPlainText } from '../posts/render-post.js';
import type { ActorSummary, WrittenBy } from '../profiles/profile.views.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import { User } from '../users/user.entity.js';
import { GROUP_EVENTS, type GroupEvent } from './group.events.js';
import {
  type RemoteComment,
  type RemoteCommentPage,
  remoteCommentPageSchema,
  remoteCommentSchema,
  type RemoteGroupCard,
  remoteGroupCardSchema,
  remoteGroupPostPageSchema,
  type RemoteImage,
  type RemoteMember,
  type RemoteMembership,
  remoteMembershipSchema,
  remoteMemberPageSchema,
  remoteLikesSchema,
  type RemotePostStates,
  remotePostStatesSchema,
  type RemoteReactions,
  type RemoteReactorPage,
  remoteReactorPageSchema,
  type RemoteWrittenBy,
} from './group-members-api.views.js';
import { GroupMember } from './group-member.entity.js';
import type { MembersQuery } from './group.schemas.js';
import type {
  GroupSummary,
  GroupView,
  MemberPage,
  MemberView,
  MembershipView,
} from './group.views.js';
import { atLeast } from './group-options.js';
import { RemoteGroup } from './remote-group.entity.js';

/** As GroupsService says it (not imported from there: it imports this). */
const groupNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'GROUP_NOT_FOUND',
    'errors.groups.notFound',
  );

/** How long a page waits for its posts' likes and comments: past it, what is kept here shows. */
const STATES_TIMEOUT_MS = 2_000;

/** Posts asked about at once: the most the API between servers takes. */
const STATES_AT_ONCE = 50;
/** Comments asked for at once, to find one: the most a page has. */
const COMMENTS_AT_ONCE = 50;
/** Pages of a post's comments read at most to find the likes of one. */
const LIKES_COMMENT_PAGES = 3;

/** A post's likes and comments, as the server of its wall counts them. */
export interface RemotePostState {
  likes: number;
  comments: number;
  liked: boolean;
  /** On a group's wall: as its server says; none from an older one. */
  permissions?: { edit: boolean; delete: boolean; pin: boolean };
  writtenBy?: WrittenBy | null;
  pinned?: boolean;
}

/** A comment kept here, with what the server of its group says to the viewer alone. */
export interface CommentThere {
  comment: Post;
  /** Left out by an older server. */
  permissions?: { edit: boolean; delete: boolean };
  writtenBy: WrittenBy | null;
  /** The comment it answers, when no copy of that one is here. */
  replyTo?: CommentView['replyTo'];
}

/** A page of a post's comments, as the server of its wall shows them. */
export interface RemoteComments {
  comments: Post[];
  likes: Map<string, { count: number; liked: boolean }>;
  /** Of those that server says the reactions to; what is kept here shows for the rest. */
  reactions: Map<string, ReactionsView>;
  nextCursor: string | null;
  /** On a group's wall, by comment: what its server says of each; null on a person's. */
  there: Map<string, CommentThere> | null;
}

/**
 * Likes counted on another server, with the asking person's own like as
 * made here (`likedHere`): theirs of a person's post goes there over
 * ActivityPub, so one on its way, or its Undo, isn't counted there yet.
 */
function withOwnLike(
  likes: number,
  likedThere: boolean,
  likedHere: boolean,
): { count: number; liked: boolean } {
  const others = Math.max(likes - (likedThere ? 1 : 0), 0);
  return { count: others + (likedHere ? 1 : 0), liked: likedHere };
}

/** Reactions counted on another server, less any emoji not known here. */
export function reactionsFrom(there: RemoteReactions): ReactionsView {
  return {
    items: there.flatMap(({ emoji, count, mine }) =>
      isReactionEmoji(emoji) ? [{ emoji, count, mine }] : [],
    ),
  };
}

/**
 * Reactions counted on another server, with those of people here as given
 * here (`here`): theirs of a comment on a person's wall go there over
 * ActivityPub, so one on its way, or never sent (its giver shows their
 * profile to signed-in people only), or its Undo, isn't counted there.
 */
function withReactionsHere(
  there: RemoteReactions,
  here: ReactionsView | undefined,
): ReactionsView {
  const counts = new Map(
    there.map(({ emoji, count, fromAskingServer }) => [
      emoji,
      { emoji, count: Math.max(count - fromAskingServer, 0), mine: false },
    ]),
  );
  for (const { emoji, count, mine } of here?.items ?? [])
    counts.set(emoji, {
      emoji,
      count: (counts.get(emoji)?.count ?? 0) + count,
      mine,
    });
  const items = [...counts.values()]
    .filter((item) => item.count > 0 && isReactionEmoji(item.emoji))
    .toSorted((a, b) => b.count - a.count);
  return {
    items: items.filter((item, n) => n < MAX_REACTION_KINDS || item.mine),
  };
}

/**
 * Comments counted on another server, with those of people here as kept
 * here (`here`): theirs of a person's post go there over ActivityPub, so
 * one on its way, or refused, or the Delete of one, isn't counted there
 * yet. `fromHere` is how many of its count that server says are of people
 * here; one that doesn't say (an older server) is taken at its word.
 */
function withOwnComments(
  comments: number,
  fromHere: number | undefined,
  here: number,
): number {
  if (fromHere === undefined) return comments;
  return Math.max(comments - fromHere, 0) + here;
}

/**
 * `theirs` (a page of comments, as their server orders it) with `own`
 * (newest first) each put before the first of theirs older than it.
 */
function newestFirst(theirs: Post[], own: Post[]): Post[] {
  const merged: Post[] = [];
  let next = 0;
  for (const comment of theirs) {
    while (
      next < own.length &&
      own[next].createdAt.getTime() > comment.createdAt.getTime()
    )
      merged.push(own[next++]);
    merged.push(comment);
  }
  return [...merged, ...own.slice(next)];
}

/** `work`'s answer, or `otherwise` once `ms` have passed. */
function inTime<T>(work: Promise<T>, ms: number, otherwise: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    work,
    new Promise<T>((resolve) => {
      timer = setTimeout(resolve, Math.max(ms, 0), otherwise);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** People looked up at once, for a list of members. */
const LOOKUPS_AT_ONCE = 5;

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
  FEDERATION_DOMAIN_BLOCKED: 'errors.groups.blockedThere',
  FORBIDDEN: 'errors.http.forbidden',
  LAST_OWNER: 'errors.groups.lastOwner',
  MEMBERSHIP_EXISTS: 'errors.groups.membershipExists',
  MEMBER_NOT_FOUND: 'errors.groups.memberNotFound',
  MEMBER_STATUS_CONFLICT: 'errors.groups.statusConflict',
  PROFILE_NOT_FOUND: 'errors.profiles.notFound',
  SERVER_UNREACHABLE: 'errors.search.serverUnreachable',
  CANNOT_POST_AS: 'errors.personas.cannotPostAs',
  COMMENT_TOO_LONG: 'errors.posts.commentTooLong',
  CONTENT_REQUIRED: 'errors.posts.contentRequired',
  NOT_PINNABLE: 'errors.posts.notPinnable',
  PERSONAS_OFF: 'errors.personas.off',
  PERSONA_LIMIT: 'errors.personas.limit',
  PERSONA_NOT_FOUND: 'errors.personas.notFound',
  PICTURES_UNAVAILABLE: 'errors.media.picturesUnavailable',
  REACTION_ONLY_ON_COMMENTS: 'errors.posts.reactionOnlyOnComments',
  TOO_MANY_REQUESTS: 'errors.http.tooManyRequests',
  WALL_CLOSED: 'errors.posts.wallClosed',
};

/** For what is only read, a server that is asked too often is a silent one. */
const { TOO_MANY_REQUESTS: _, ...READ_ERRORS } = RELAYED_ERRORS;

/** What is read with a POST: it names many posts. */
const POSTS_STATE = '/posts/state';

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
 *
 * The same API counts the likes and comments of posts on the walls of
 * people of other Pletyvo servers, and pages their comments (`states()`,
 * `comments()`), when their server answers for its people: read only, as
 * it shows them to the viewer; liking and commenting those still go over
 * ActivityPub. While it is silent, what is kept here shows.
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
    private readonly remoteActors: RemoteActors,
    private readonly servers: BetweenServers,
    private readonly remotePictures: RemotePictures,
    private readonly wallPosts: RemoteWallPosts,
    private readonly peers: GroupPeers,
    private readonly memberships: RemoteGroupMemberships,
    private readonly copies: MembershipCopies,
    private readonly profiles: ProfilesService,
    private readonly media: MediaService,
    private readonly urls: InstanceUrls,
    private readonly activity: ActivityLog,
    private readonly blocks: FederationBlocks,
    private readonly events: EventEmitter2,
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
    const asked = await databaseNow(this.db);
    try {
      const card = await this.call(
        viewer,
        group,
        'GET',
        `/groups/${this.slugOf(group)}`,
        remoteGroupCardSchema,
      );
      return await this.taken(viewer, group, card, asked);
    } catch (error) {
      if (error instanceof Unreachable) return this.lastKnown(viewer, group);
      if (
        error instanceof AppException &&
        error.errorCode === 'GROUP_NOT_FOUND'
      )
        await this.keepMembership(viewer, group, null, { asked });
      throw error;
    }
  }

  /** The group as its server just answered it: the person's membership and its card kept, and shown. */
  async taken(
    viewer: Viewer,
    group: Actor,
    card: RemoteGroupCard,
    asked: Date,
  ): Promise<GroupView> {
    await this.keepMembership(viewer, group, card.membership, { asked });
    const kept = await this.keepCard(group, card, new Budget());
    return this.viewOf(group, card, false, await this.pictures(kept));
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
      const asked = await databaseNow(this.db);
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
        const kept = await this.wallPosts.keep(
          group,
          {
            ...item,
            visibility:
              item.visibility === 'members' ? 'followers' : item.visibility,
          },
          budget,
          asked,
        );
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
    { status, cursor, limit }: MembersQuery,
  ): Promise<MemberPage> {
    const group = await this.group(viewer, name);
    const query = new URLSearchParams({ limit: String(limit) });
    if (status !== 'active') query.set('status', status);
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
    return {
      items: await this.memberViews(page.items),
      nextCursor: page.nextCursor,
    };
  }

  /** People in the group's lists, as its server gives them; who can't be read is left out. */
  async memberViews(members: RemoteMember[]): Promise<MemberView[]> {
    const actors = new Map<string, Actor>();
    const budget = new Budget();
    await inTurns(members, LOOKUPS_AT_ONCE, async (item) => {
      const actor = await this.servers.actorAt(item.actor.uri, budget);
      if (actor) actors.set(item.actor.uri, actor);
    });
    const summaries = await this.profiles.summaries(
      [...actors.values()].map((actor) => actor.id),
    );
    return members.flatMap(({ id, actor: { uri }, role, status, joinedAt }) => {
      const actor = actors.get(uri);
      const summary = actor && summaries.get(actor.id);
      return summary
        ? [{ id: id ?? null, actor: summary, role, status, joinedAt }]
        : [];
    });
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
    // Without its id and revision, which are between servers.
    const { role, status, joinedAt } = membership;
    return { role, status, joinedAt };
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
   * The likes and comments of those of `posts` on walls of other servers,
   * as their servers count them for `viewer`: one request per server,
   * within STATES_TIMEOUT_MS, of the posts of groups there, and of the
   * posts of people there that are their server's, when it is known to
   * answer for its people (`knownToAnswerForPeople()`, never waited for: a
   * server not known yet counts here this time). A server silent by then
   * is left out, as is a blocked one, never asked: what is kept here shows
   * for its posts. The viewer's own like of a person's post is the one
   * made here (`withOwnLike()`), and its comments by people here are those
   * kept here (`withOwnComments()`).
   */
  async states(
    viewer: Viewer | null,
    posts: Post[],
  ): Promise<Map<string, RemotePostState>> {
    const found = new Map<string, RemotePostState>();
    if (!viewer?.id || posts.length === 0) return found;
    const walls = await this.actorRows.findBy({
      id: In([...new Set(posts.map((post) => post.wallActorId))]),
      type: In(['group', 'person']),
      domain: Not(IsNull()),
    });
    if (walls.length === 0) return found;
    const wallOf = new Map(walls.map((wall) => [wall.id, wall]));
    const byServer = new Map<
      string,
      { target: Actor; groups: Post[]; people: Post[] }
    >();
    for (const post of posts) {
      const wall = wallOf.get(post.wallActorId);
      if (!wall) continue;
      // On a person's wall, one of another server than theirs (come over
      // ActivityPub): theirs knows nothing of it.
      if (wall.type === 'person' && !ofServer(wall, post.uri)) continue;
      const server = new URL(wall.uri).origin;
      const entry = byServer.get(server) ?? {
        target: wall,
        groups: [],
        people: [],
      };
      (wall.type === 'group' ? entry.groups : entry.people).push(post);
      byServer.set(server, entry);
    }
    await Promise.all(
      [...byServer.values()].map(async ({ target, groups, people }) => {
        const until = Date.now() + STATES_TIMEOUT_MS;
        try {
          if (await this.blocks.isBlockedUrl(target.uri)) return;
          const theirs = [
            ...groups,
            ...(people.length > 0 && this.knownToAnswerForPeople(target)
              ? people
              : []),
          ].slice(0, STATES_AT_ONCE);
          if (theirs.length === 0) return;
          const answer: RemotePostStates = await this.call(
            viewer,
            target,
            'POST',
            POSTS_STATE,
            remotePostStatesSchema,
            { uris: theirs.map((post) => post.uri) },
            Math.max(until - Date.now(), 1),
          );
          const byUri = new Map(theirs.map((post) => [post.uri, post]));
          const answered = answer.items.flatMap((item) => {
            const post = byUri.get(item.uri);
            return post ? [{ item, post }] : [];
          });
          const ofPeople = answered
            .filter(
              ({ post }) => wallOf.get(post.wallActorId)!.type !== 'group',
            )
            .map(({ post }) => post.id);
          const [ownLikes, ownComments] = await Promise.all([
            this.likedHere(viewer, ofPeople),
            this.commentsHere(ofPeople),
          ]);
          const writers = await this.writersOf(
            answered.map(({ item }) => item),
            new Budget(Math.max(until - Date.now(), 1)),
          );
          for (const { item, post } of answered) {
            if (wallOf.get(post.wallActorId)!.type === 'group') {
              found.set(post.id, {
                likes: item.likes,
                comments: item.comments,
                liked: item.liked,
                permissions: item.permissions,
                writtenBy: this.writtenBy(item, writers),
                pinned: item.pinned,
              });
              continue;
            }
            const likes = withOwnLike(
              item.likes,
              item.liked,
              ownLikes.has(post.id),
            );
            found.set(post.id, {
              likes: likes.count,
              comments: withOwnComments(
                item.comments,
                item.commentsFromAskingServer,
                ownComments.get(post.id) ?? 0,
              ),
              liked: likes.liked,
            });
          }
          // Left out though kept here for members: the person may be no
          // longer one there (a Remove that never came). Their membership
          // is read again, in the background.
          const asked = new Set(answer.items.map((item) => item.uri));
          const doubtful = new Set(
            theirs
              .filter(
                (post) =>
                  wallOf.get(post.wallActorId)!.type === 'group' &&
                  post.visibility === 'followers' &&
                  !asked.has(post.uri),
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
   * Who wrote what a server says was written as a persona or as its group,
   * and whom the comments answer, by uri.
   */
  private async writersOf(
    items: Pick<Partial<RemoteComment>, 'writtenBy' | 'replyTo'>[],
    budget: Budget,
  ): Promise<Map<string, ActorSummary>> {
    const uris = [
      ...new Set(
        items.flatMap((item) => [
          ...(item.writtenBy ? [item.writtenBy.actor.uri] : []),
          ...(item.replyTo ? [item.replyTo.author.uri] : []),
        ]),
      ),
    ];
    if (uris.length === 0) return new Map();
    const ids = new Map<string, string>();
    await inTurns(uris, LOOKUPS_AT_ONCE, async (uri) => {
      const actor = await this.servers.actorAt(uri, budget);
      if (actor) ids.set(uri, actor.id);
    });
    const summaries = await this.profiles.summaries([...ids.values()]);
    return new Map(
      [...ids].flatMap(([uri, id]) => {
        const summary = summaries.get(id);
        return summary ? [[uri, summary] as const] : [];
      }),
    );
  }

  private writtenBy(
    { writtenBy }: { writtenBy?: RemoteWrittenBy | null },
    writers: Map<string, ActorSummary>,
  ): WrittenBy | null {
    const actor = writtenBy && writers.get(writtenBy.actor.uri);
    return actor ? { actor, visibleTo: writtenBy.visibleTo } : null;
  }

  /**
   * Notes which comment each of these answers, by the word of the server
   * they are on, where a copy of both is here under the same post.
   */
  private async linkReplies(
    pairs: { kept: Post; item: RemoteComment }[],
  ): Promise<void> {
    const open = pairs.filter(
      ({ kept, item }) =>
        item.replyTo && !kept.replyToCommentId && item.uri === kept.uri,
    );
    if (open.length === 0) return;
    const answered = await this.posts.findBy({
      uri: In(open.map(({ item }) => item.replyTo!.uri)),
      replyToPostId: In(open.map(({ kept }) => kept.replyToPostId)),
    });
    for (const { kept, item } of open) {
      const found = answered.find(
        (row) =>
          row.uri === item.replyTo!.uri &&
          row.replyToPostId === kept.replyToPostId &&
          row.id !== kept.id,
      );
      if (!found) continue;
      await this.posts.update({ id: kept.id }, { replyToCommentId: found.id });
      kept.replyToCommentId = found.id;
    }
  }

  /** A comment of a group's, kept here, with what its server says of it to the viewer. */
  async commentThere(
    comment: Post,
    item: RemoteComment,
    budget: Budget,
  ): Promise<CommentThere> {
    const writers = await this.writersOf([item], budget);
    await this.linkReplies([{ kept: comment, item }]);
    return {
      comment,
      permissions: item.permissions,
      writtenBy: this.writtenBy(item, writers),
      replyTo: answeredThere(item, writers),
    };
  }

  /**
   * The likes of a post or comment on the wall of a person of another
   * server, as `viewer` sees them on its page (`states()`, `comments()`):
   * counted there, with their own like as made here; for a like or its
   * taking back, so its answer is what a reload shows. Null when they are
   * counted here: not on such a wall, or not read from there
   * (`readsFromPerson()`, not waiting to know whether it answers for its
   * people), or not answered within STATES_TIMEOUT_MS. A comment is looked
   * for in the first few pages of its post's comments there.
   */
  async likesThere(
    viewer: Viewer,
    post: Post,
  ): Promise<{ count: number; liked: boolean } | null> {
    if (!post.replyToPostId) {
      const wall = await this.actorRows.findOneBy({ id: post.wallActorId });
      if (wall?.type !== 'person' || wall.domain === null) return null;
      const state = (await this.states(viewer, [post])).get(post.id);
      return state ? { count: state.likes, liked: state.liked } : null;
    }
    const until = Date.now() + STATES_TIMEOUT_MS;
    const parent = await this.posts.findOneBy({
      id: post.replyToPostId,
      deletedAt: IsNull(),
    });
    const wall =
      parent && (await this.actorRows.findOneBy({ id: parent.wallActorId }));
    if (
      !parent ||
      !wall ||
      !(await this.readsFromPerson(viewer, wall, parent, { wait: false }))
    )
      return null;
    let cursor: string | null = null;
    for (let n = 0; n < LIKES_COMMENT_PAGES && until - Date.now() > 0; n++) {
      const query = new URLSearchParams({
        uri: parent.uri,
        limit: String(COMMENTS_AT_ONCE),
      });
      if (cursor) query.set('cursor', cursor);
      let page: RemoteCommentPage;
      try {
        page = await this.call(
          viewer,
          wall,
          'GET',
          `/posts/comments?${query}`,
          remoteCommentPageSchema,
          undefined,
          Math.max(until - Date.now(), 1),
        );
      } catch {
        // Silent, or saying no: counted here.
        return null;
      }
      const item = page.items.find((comment) => comment.uri === post.uri);
      if (item) {
        const own = await this.likedHere(viewer, [post.id]);
        return withOwnLike(item.likes, item.liked, own.has(post.id));
      }
      if (!page.nextCursor) return null;
      cursor = page.nextCursor;
    }
    return null;
  }

  /**
   * Whether what is under `post` (on `wall`) is read from the server of
   * `wall` for `viewer`: someone signed in here, on the wall of a person
   * of another server, a post of their server, which isn't blocked and
   * says it answers for its people: waited for no longer than for counts
   * when `wait` (the comments), else as far as is known now (a like's
   * count); what is kept here shows until it is known.
   */
  private async readsFromPerson(
    viewer: Viewer,
    wall: Actor,
    post: Pick<Post, 'uri'>,
    { wait }: { wait: boolean },
  ): Promise<boolean> {
    return (
      (await this.mayAskOfPerson(viewer, wall, post)) &&
      (wait
        ? await inTime(
            this.saysItAnswersForPeople(wall),
            STATES_TIMEOUT_MS,
            false,
          )
        : this.knownToAnswerForPeople(wall))
    );
  }

  /** `readsFromPerson()`, but for whether that server answers for its people. */
  private async mayAskOfPerson(
    viewer: Viewer,
    wall: Actor,
    post: Pick<Post, 'uri'>,
  ): Promise<boolean> {
    return (
      wall.type === 'person' &&
      wall.domain !== null &&
      !!viewer.id &&
      ofServer(wall, post.uri) &&
      !(await this.blocks.isBlockedUrl(wall.uri))
    );
  }

  /**
   * Whether the server of `actor` (on another server) says it answers for
   * its people (NodeInfo): only one that says so is asked about their
   * posts; one that says no, or is silent about it, is not.
   */
  private async saysItAnswersForPeople(actor: Actor): Promise<boolean> {
    const host = new URL(actor.uri).host;
    return (await this.peers.status(host, 'profiles')) === 'yes';
  }

  /**
   * `saysItAnswersForPeople()`, as far as is known now, never waited for
   * (GroupPeers.cached()): a server not known yet says no this time, and
   * is asked in the background, for the next.
   */
  private knownToAnswerForPeople(actor: Actor): boolean {
    const host = new URL(actor.uri).host;
    return this.peers.cached(host, 'profiles') === 'yes';
  }

  /** Live comments of people here under each of the posts `postIds`, by post id. */
  private async commentsHere(postIds: string[]): Promise<Map<string, number>> {
    if (postIds.length === 0) return new Map();
    const rows = await this.posts
      .createQueryBuilder('comment')
      .innerJoin(Actor, 'author', 'author.id = comment.authorActorId')
      .select('comment.replyToPostId', 'postId')
      .addSelect('COUNT(*)::int', 'count')
      .where('comment.replyToPostId IN (:...postIds)', { postIds })
      .andWhere('comment.deletedAt IS NULL')
      .andWhere('author.domain IS NULL')
      .groupBy('comment.replyToPostId')
      .getRawMany<{ postId: string; count: number }>();
    return new Map(rows.map((row) => [row.postId, row.count]));
  }

  /**
   * Live comments of people here under `post` (on the wall of a person of
   * another server, a post of theirs) that `page`, the first page of its
   * comments there, lacks: theirs go there over ActivityPub, so one on its
   * way, or refused there, isn't listed there. Those newer than the
   * page's oldest, or all of them when it is the only page, so none shows
   * again on a later page; at most `limit`, newest first. The rules are
   * those of its comments kept here (`PostsService.comments()`).
   */
  private async ownNotThere(
    viewer: Viewer,
    post: Post,
    page: RemoteCommentPage,
    limit: number,
  ): Promise<Post[]> {
    const query = this.posts
      .createQueryBuilder('comment')
      .innerJoin(Actor, 'author', 'author.id = comment.authorActorId')
      .where('comment.replyToPostId = :post', { post: post.id })
      .andWhere('comment.deletedAt IS NULL')
      .andWhere('author.domain IS NULL');
    whereShownElsewhere(query, 'comment', viewer);
    const uris = page.items.map((item) => item.uri);
    if (uris.length > 0)
      query.andWhere('comment.uri NOT IN (:...uris)', { uris });
    if (page.nextCursor && page.items.length > 0) {
      const oldest = Math.min(
        ...page.items.map((item) => item.createdAt.getTime()),
      );
      query.andWhere('comment.createdAt > :oldest', {
        oldest: new Date(oldest),
      });
    }
    return query
      .orderBy('comment.createdAt', 'DESC')
      .addOrderBy('comment.id', 'DESC')
      .limit(limit)
      .getMany();
  }

  /** Those of the posts (or comments) `ids` that `viewer` likes here. */
  private async likedHere(viewer: Viewer, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.db.getRepository(PostLike).find({
      select: { postId: true },
      where: { actorId: viewer.actorId, postId: In(ids) },
    });
    return new Set(rows.map((row) => row.postId));
  }

  /** The reactions people here gave to each of the comments `ids`, by comment id. */
  private reactionsHere(
    viewer: Viewer,
    ids: string[],
  ): Promise<Map<string, ReactionsView>> {
    return reactionsOfMany(this.db.manager, ids, viewer.actorId, {
      domain: null,
    });
  }

  /**
   * The reactions to a comment on the wall of a person of another server,
   * as `viewer` sees them among its post's comments (`comments()`): for a
   * reaction or its taking back, so its answer is what a reload shows.
   * Null when they are counted here, as for `likesThere()`; 'silent' when
   * that server counts them but didn't say, or isn't known to yet.
   */
  async reactionsThere(
    viewer: Viewer,
    comment: Post,
  ): Promise<ReactionsView | 'silent' | null> {
    const wall = await this.actorRows.findOneBy({ id: comment.wallActorId });
    if (!wall || !(await this.mayAskOfPerson(viewer, wall, comment)))
      return null;
    const answers = this.peers.cached(new URL(wall.uri).host, 'profiles');
    if (answers === 'no') return null;
    if (answers !== 'yes') return 'silent';
    const page = await this.reactionPage(
      viewer,
      wall,
      comment,
      { limit: 1 },
      STATES_TIMEOUT_MS,
    );
    if (!page || page === 'silent') return page;
    const here = await this.reactionsHere(viewer, [comment.id]);
    return withReactionsHere(page.reactions, here.get(comment.id));
  }

  /**
   * Who reacted to a comment written on the server of its wall, a group's
   * or a person's there: on a person's, first people here, as kept here,
   * then the rest, as that server says. It is never believed about people
   * here: they gave only what is kept here.
   * Null for any other comment, and while that server doesn't say (silent,
   * blocked, or an older one): those kept here show. A later page it
   * doesn't say is a 502, never the end of the list.
   */
  async reactorsThere(
    viewer: Viewer,
    comment: Post,
    { cursor, limit }: PageQuery,
  ): Promise<ReactorPage | null> {
    const wall = await this.actorRows.findOneBy({ id: comment.wallActorId });
    if (
      !wall ||
      wall.domain === null ||
      !viewer.id ||
      !ofServer(wall, comment.uri)
    )
      return null;
    const group = wall.type === 'group';
    // Someone whose reaction is kept here: the page before ended with it.
    const after =
      cursor &&
      (await this.actorRows
        .createQueryBuilder('actor')
        .innerJoin(PostReaction, 'given', 'given.actorId = actor.id')
        .where('actor.id = :cursor', { cursor })
        .andWhere('given.postId = :id', { id: comment.id })
        .getOne());
    // Of a list of those kept here alone: it goes on as one.
    if (after && (group || after.domain !== null)) return null;
    const answers = await this.answersAbout(viewer, wall, comment);
    if (answers === 'no') return null;
    const here =
      group || (cursor && !after)
        ? []
        : await reactorsOf(this.db.manager, comment.id, {
            cursor,
            limit,
            domain: null,
          });
    if (here.length === limit)
      return {
        items: await this.reactorViews(here),
        nextCursor: here[here.length - 1].actorId,
      };
    const page =
      answers === 'yes'
        ? await this.reactionPage(viewer, wall, comment, {
            cursor: after ? undefined : cursor,
            limit: limit - here.length,
          })
        : 'silent';
    if (!page || page === 'silent') {
      if (cursor && (page || !after)) throw this.unreachable(wall);
      return null;
    }
    const actors = new Map<string, Actor>();
    const budget = new Budget();
    await inTurns(page.items, LOOKUPS_AT_ONCE, async (item) => {
      const actor = await this.servers.actorAt(item.actor.uri, budget);
      if (actor) actors.set(item.actor.uri, actor);
    });
    // In a group, those of people here come among the rest: only as given.
    const givenHere = new Map(
      group
        ? (
            await this.db.manager.findBy(PostReaction, {
              postId: comment.id,
              actorId: In([...actors.values()].map((actor) => actor.id)),
            })
          ).map((row) => [row.actorId, row.emoji])
        : [],
    );
    const there = page.items.flatMap((item) => {
      const actor = actors.get(item.actor.uri);
      return actor &&
        isReactionEmoji(item.emoji) &&
        (actor.domain !== null || givenHere.get(actor.id) === item.emoji)
        ? [{ actorId: actor.id, emoji: item.emoji }]
        : [];
    });
    return {
      items: await this.reactorViews([...here, ...there]),
      nextCursor: page.nextCursor,
    };
  }

  /** Whether the server of `wall` is asked who reacted to `comment` on it; 'unknown' while it is silent. */
  private async answersAbout(
    viewer: Viewer,
    wall: Actor,
    comment: Post,
  ): Promise<PeerStatus> {
    if (wall.type === 'group')
      return (await this.blocks.isBlockedUrl(wall.uri)) ? 'no' : 'yes';
    if (!(await this.mayAskOfPerson(viewer, wall, comment))) return 'no';
    return inTime<PeerStatus>(
      this.peers.status(new URL(wall.uri).host, 'profiles'),
      STATES_TIMEOUT_MS,
      'unknown',
    );
  }

  private async reactorViews(
    given: { actorId: string; emoji: string }[],
  ): Promise<ReactorPage['items']> {
    const summaries = await this.profiles.summaries(
      given.map((item) => item.actorId),
    );
    return given.flatMap(({ actorId, emoji }) => {
      const actor = summaries.get(actorId);
      return actor ? [{ actor, emoji }] : [];
    });
  }

  /**
   * A page of the reactions to `comment` from the server of `wall`; null when it
   * has none to give (an older server, or the comment is gone there),
   * 'silent' when it doesn't answer.
   */
  private async reactionPage(
    viewer: Viewer,
    wall: Actor,
    comment: Post,
    { cursor, limit }: PageQuery,
    timeoutMs?: number,
  ): Promise<RemoteReactorPage | 'silent' | null> {
    const query = new URLSearchParams({
      uri: comment.uri,
      limit: String(limit),
    });
    if (cursor) query.set('cursor', cursor);
    try {
      return await this.servers.call(
        viewer,
        wall,
        '/group-members-api',
        'GET',
        `/comments/reactions?${query}`,
        remoteReactorPageSchema,
        // What an older server says of a route it doesn't have.
        { ...READ_ERRORS, NOT_FOUND: 'errors.posts.notFound' },
        undefined,
        timeoutMs,
      );
    } catch (error) {
      if (error instanceof Unreachable) return 'silent';
      if (error instanceof AppException) return null;
      throw error;
    }
  }

  /**
   * Reads `viewer`'s membership of `group` there again and keeps it as its
   * server says, while their copy here says they are a member; as it was
   * when that server is silent.
   */
  private async recheck(viewer: Viewer, group: Actor): Promise<void> {
    // Runs on its own (nobody waits for it): it never throws.
    const asked = await databaseNow(this.db).catch(() => null);
    if (!asked) return;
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
        asked,
        anew: false,
      });
    } catch (error) {
      // No such group there now: as when the person opens it. Silent, or
      // anything else: as it was.
      if (
        error instanceof AppException &&
        error.errorCode === 'GROUP_NOT_FOUND'
      )
        await this.keepMembership(viewer, group, null, { asked }).catch(
          () => undefined,
        );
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
   * The comments under the post, as the server of its wall shows them to
   * `viewer`, kept here by uri (for their ids here), each with its likes
   * as that server counts them: on the wall of a group of another server
   * (its silence a 502), or of a person of another server, for a post of
   * theirs, when it says it answers for its people (`readsFromPerson()`), asked
   * in `viewer`'s name, its first page with the comments of people here
   * it lacks (`ownNotThere()`). Null for any other post, for a blocked server, and
   * while a person's server is silent (or not known yet to answer for its
   * people): what is kept here shows, as before.
   */
  async comments(
    viewer: Viewer,
    post: Post,
    { cursor, limit }: PageQuery,
  ): Promise<RemoteComments | null> {
    const wall = await this.actorRows.findOneBy({ id: post.wallActorId });
    if (!wall || wall.domain === null) return null;
    const group = wall.type === 'group';
    if (
      !group &&
      !(await this.readsFromPerson(viewer, wall, post, { wait: true }))
    )
      return null;
    const query = new URLSearchParams({
      uri: post.uri,
      limit: String(limit),
    });
    if (cursor) query.set('cursor', cursor);
    const asked = await databaseNow(this.db);
    const ask = () =>
      this.call(
        viewer,
        wall,
        'GET',
        `/posts/comments?${query}`,
        remoteCommentPageSchema,
      );
    let page: RemoteCommentPage;
    if (group) {
      page = await this.act(viewer, wall, ask);
    } else {
      try {
        page = await ask();
      } catch (error) {
        if (error instanceof Unreachable) return null;
        throw error;
      }
    }
    let comments: Post[] = [];
    const likes = new Map<string, { count: number; liked: boolean }>();
    const reactionsThere = new Map<string, RemoteReactions>();
    const there = new Map<string, CommentThere>();
    const pairs: { kept: Post; item: RemoteComment }[] = [];
    const budget = new Budget();
    const writers = group
      ? await this.writersOf(page.items, budget)
      : new Map<string, ActorSummary>();
    for (const item of page.items) {
      const kept = await this.keepComment(wall, post, item, budget, { asked });
      if (!kept) continue;
      comments.push(kept);
      pairs.push({ kept, item });
      there.set(kept.id, {
        comment: kept,
        permissions: item.permissions,
        writtenBy: this.writtenBy(item, writers),
        replyTo: answeredThere(item, writers),
      });
      likes.set(kept.id, { count: item.likes, liked: item.liked });
      // One written on yet another server, or here: its reactions go there.
      if (item.reactions && ofServer(wall, item.uri))
        reactionsThere.set(kept.id, item.reactions);
    }
    // Newest first: what they answer is kept by now, when on this page.
    await this.linkReplies(pairs);
    if (!group) {
      const own = await this.likedHere(
        viewer,
        comments.map((comment) => comment.id),
      );
      for (const [id, there] of likes)
        likes.set(id, withOwnLike(there.count, there.liked, own.has(id)));
      // Those of people here not there yet, with their likes here.
      if (!cursor)
        comments = newestFirst(
          comments,
          await this.ownNotThere(viewer, post, page, limit),
        );
    }
    // Those of people here in a group are given there: its server alone counts.
    const here = group
      ? null
      : await this.reactionsHere(viewer, [...reactionsThere.keys()]);
    const reactions = new Map(
      [...reactionsThere].map(([id, there]) => [
        id,
        here ? withReactionsHere(there, here.get(id)) : reactionsFrom(there),
      ]),
    );
    return {
      comments,
      likes,
      reactions,
      nextCursor: page.nextCursor,
      there: group ? there : null,
    };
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
    const kept = await this.keepComment(group, post, made, new Budget(), {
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
          ? {
              role: row.originRole ?? row.role,
              status: row.status,
              joinedAt: row.joinedAt,
            }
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
  async group(viewer: Viewer | null, name: string): Promise<Actor> {
    const address = this.address(name);
    if (!address || !viewer?.id) throw groupNotFound();
    // Blocked: neither asked nor used, known here or not.
    if (await this.blocks.isBlocked(address.host)) throw serverBlocked();
    // A server that says it takes no group members has none for people
    // here; a silent one is asked all the same (its silence shows then).
    if ((await this.peers.status(address.host)) === 'no') throw groupNotFound();
    let actor: Actor;
    try {
      actor = await this.remoteActors.find(viewer, address.name, address.host, {
        type: 'group',
      });
    } catch (error) {
      if (error instanceof AppException && error.getStatus() === 404)
        throw groupNotFound();
      throw error;
    }
    if (actor.type !== 'group') throw groupNotFound();
    return actor;
  }

  /** The role of someone here changed there (RemoteGroupMemberships.roleChanged()): read again. */
  @OnEvent(GROUP_EVENTS.roleChangedThere, { async: true })
  async roleChangedThere({
    groupId,
    memberActorId,
  }: GroupEvent): Promise<void> {
    const group = await this.actorRows.findOneBy({ id: groupId });
    if (group?.type !== 'group' || group.domain === null) return;
    // Silent, or an error: read when the person next opens the group.
    await this.recheck({ id: null, actorId: memberActorId }, group).catch(
      () => undefined,
    );
  }

  /** The group whose wall the post is on. */
  async wallOf(post: Pick<Post, 'wallActorId'>): Promise<Actor> {
    const group = await this.actorRows.findOneBy({ id: post.wallActorId });
    if (!group || group.type !== 'group' || group.domain === null)
      throw groupNotFound();
    return group;
  }

  /**
   * Keeps a comment under the post (on `wall`) here, by uri, its words
   * read as plain text. By someone here only when this server relayed it
   * for them (`relayedFor`, their actor, for a server that names no
   * drafts; else by its draft, RelayedWrites): the group's server names
   * nobody here as the author of anything else. With `own`, it shows that
   * in place of the pictures there. One forgotten with its post for
   * members (or friends) comes back with it, unless it was deleted after
   * its page was `asked` for (its server's deletion came meanwhile); a
   * later edit here stays. On a person's wall, comments of their server
   * are kept as written there by its people; one of this server or a
   * third one came over ActivityPub, and is shown as it came, if it did.
   */
  async keepComment(
    wall: Actor,
    post: Post,
    item: RemoteComment,
    budget: Budget,
    {
      relayedFor,
      asked,
      own,
    }: { relayedFor?: string; asked?: Date; own?: OwnAttachments } = {},
  ): Promise<Post | null> {
    if (!ofServer(wall, item.uri)) {
      // A group's are all kept on its server (whoever wrote them).
      if (wall.type === 'group') return null;
      const known = await this.posts.findOneBy({
        uri: item.uri,
        deletedAt: IsNull(),
      });
      return known?.replyToPostId === post.id &&
        known.wallActorId === post.wallActorId
        ? known
        : null;
    }
    // Their server names only its own people as the authors of its own.
    if (wall.type !== 'group' && !ofServer(wall, item.author.uri)) return null;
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
        const back = await this.wallPosts.wordsBack(known, { text, html });
        if (!back) return null;
        const { affected } = await this.posts.update(
          { id: known.id, deletedAt: LessThan(asked) },
          {
            deletedAt: null,
            forgottenSource: null,
            contentSource: back.text,
            contentHtml: back.html,
            editedAt: notLater(item.editedAt),
          },
        );
        if (!affected) return null;
        return this.wallPosts.refreshContent(
          await this.posts.findOneByOrFail({ id: known.id }),
          item,
          budget,
        );
      }
      // Theirs change by their own edits from here, never by its word.
      if (wall.type === 'group' && (await this.wallPosts.writtenHere(known)))
        return this.wallPosts.refreshPictures(known, item, budget);
      return this.wallPosts.refreshContent(known, item, budget, text, html);
    }
    const author = await this.servers.actorAt(item.author.uri, budget);
    if (
      !author ||
      (author.domain === null &&
        author.id !== relayedFor &&
        !(await this.wallPosts.sentFromHere(author, wall, item)))
    )
      return null;
    const { raw } = await this.posts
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
      .returning('id')
      .execute();
    const saved = await this.posts.findOneBy({ uri: item.uri });
    if (!saved || saved.replyToPostId !== post.id) return null;
    if (
      own &&
      (raw as unknown[]).length > 0 &&
      (await this.wallPosts.attachOwn(saved, own))
    )
      return saved;
    return this.wallPosts.refreshContent(saved, item, budget);
  }

  slugOf(group: Actor): string {
    return encodeURIComponent(group.username!);
  }

  /**
   * Runs what asks or changes something there; its silence is a 502. When
   * its server says the person is no longer in the group (or there is no
   * group), their copy here goes; when a post is gone for them, or they may
   * not do it, their membership is read again.
   */
  async act<T>(
    viewer: Viewer,
    group: Actor,
    work: () => Promise<T>,
  ): Promise<T> {
    const asked = await databaseNow(this.db);
    try {
      return await work();
    } catch (error) {
      if (error instanceof Unreachable) throw this.unreachable(group);
      if (error instanceof AppException) {
        if (['NOT_A_MEMBER', 'GROUP_NOT_FOUND'].includes(error.errorCode))
          await this.keepMembership(viewer, group, null, { asked });
        else if (['POST_NOT_FOUND', 'FORBIDDEN'].includes(error.errorCode)) {
          const askedAgain = await databaseNow(this.db);
          await this.call(
            viewer,
            group,
            'GET',
            `/groups/${this.slugOf(group)}`,
            remoteGroupCardSchema,
          )
            .then((card) =>
              this.keepMembership(viewer, group, card.membership, {
                asked: askedAgain,
              }),
            )
            .catch(() => undefined);
        }
      }
      throw error;
    }
  }

  unreachable(group: Actor): AppException {
    return new AppException(
      HttpStatus.BAD_GATEWAY,
      'REMOTE_SERVER_UNREACHABLE',
      'errors.groups.remoteUnreachable',
      { server: group.domain },
    );
  }

  /**
   * A signed request of the group API there, in `viewer`'s name
   * (BetweenServers.call): its errors come back as this server's for the
   * same code (RELAYED_ERRORS); silence, a failure there or an answer that
   * isn't what the schema says, as Unreachable. So does its being asked too
   * often, for what is only read: the copy kept here is shown then.
   */
  call<S extends z.ZodType>(
    viewer: Viewer,
    group: Actor,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    schema: S | null,
    body?: object,
    timeoutMs?: number,
  ): Promise<z.infer<S>> {
    return this.servers.call(
      viewer,
      group,
      '/group-members-api',
      method,
      path,
      schema,
      method === 'GET' || path === POSTS_STATE ? READ_ERRORS : RELAYED_ERRORS,
      body,
      timeoutMs,
    );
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
          ? {
              role: row.originRole ?? row.role,
              status: row.status,
              joinedAt: row.joinedAt,
            }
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
      // As its server says; an older one says nothing: no.
      personasAllowed: card.personasAllowed ?? false,
      membersWriteAsGroup: card.membersWriteAsGroup ?? false,
      membersHidden: card.membersHidden ?? !card.permissions.seeMembers,
      hiddenFromSearch: card.hiddenFromSearch ?? false,
      appearance: {
        accent: card.accent,
        coverPattern: card.coverPattern,
        ...pictures,
      },
      counts: card.counts,
      membership: card.membership && {
        role: card.membership.role,
        status: card.membership.status,
        joinedAt: card.membership.joinedAt,
      },
      permissions: {
        edit: card.permissions.edit ?? false,
        post: card.permissions.post ?? false,
        writeAsGroup: card.permissions.writeAsGroup ?? false,
        moderate: card.permissions.moderate ?? false,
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
   * kept here. An answer older than what is known changes nothing
   * (MembershipCopies): by the membership it names, or, when it says there
   * is none, by when it was `asked` for (left out: it is so for sure, the
   * person left). Without `anew`, a copy that is gone stays gone.
   */
  private async keepMembership(
    viewer: Viewer,
    group: Actor,
    membership: RemoteMembership | null,
    { asked, anew = true }: { asked?: Date; anew?: boolean } = {},
  ): Promise<void> {
    const own = { groupActorId: group.id, memberActorId: viewer.actorId };
    // None, or a ban (not kept: its server answers it whenever asked).
    if (!membership || membership.status === 'banned') {
      const ended = await this.copies.end(own, { id: membership?.id, asked });
      if (ended) await this.memberships.dropped(ended);
      return;
    }
    const { id, revision = 0, role, status, joinedAt } = membership;
    const applied = await this.copies.apply(
      own,
      { status, joinedAt, role, ref: id ? { id, revision } : null },
      // Gone meanwhile, when it is only read again (`anew` false).
      (step) => anew || step !== 'insert',
    );
    if (!applied) return;
    const { before, after, replaced } = applied;
    if (moderatesThere(before) !== moderatesThere(after))
      this.events.emit(GROUP_EVENTS.accessChanged, {
        groupId: group.id,
        membershipId: after.id,
        actorId: group.id,
        memberActorId: viewer.actorId,
      } satisfies GroupEvent);
    // Another membership now, or no longer a member (only asking, or
    // invited again): their access goes as if the row had, and the posts
    // for members once nobody here is one; the new row stays.
    if (
      before &&
      (replaced || (before.status === 'active' && status !== 'active'))
    )
      await this.memberships.dropped(before);
    if (status === 'active' && before?.status !== 'active')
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
      const copied = await this.remotePictures.copy(
        group,
        picture,
        kind,
        budget,
      );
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

  private record(event: ActivityEvent, viewer: Viewer, group: Actor): void {
    this.activity.record(event, {
      userId: viewer.id ?? undefined,
      actorId: viewer.actorId,
      groupId: group.id,
    });
  }
}

/** Whether the copy's person moderates the group there: they are shown its requests to join. */
const moderatesThere = (copy: GroupMember | null): boolean =>
  copy?.status === 'active' && atLeast(copy.originRole, 'moderator');

/** The comment `item` answers, as its server names it: no copy of it here. */
function answeredThere(
  { replyTo }: RemoteComment,
  people: Map<string, ActorSummary>,
): CommentView['replyTo'] {
  const author = replyTo && people.get(replyTo.author.uri);
  return author ? { id: null, author } : null;
}
