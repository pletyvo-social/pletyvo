import { HttpStatus, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Repository } from 'typeorm';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { newId } from '../common/ids.js';
import { Follow } from '../follows/follow.entity.js';
import { type Friendship, friendshipOf } from '../follows/follows.service.js';
import { Post } from '../posts/post.entity.js';
import { whereVisible } from '../posts/post-visibility.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import { User } from '../users/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { NotificationSettings } from './notification-settings.entity.js';
import {
  NotificationStream,
  sseMessage,
  type StreamEvent,
} from './notification-stream.js';
import {
  groupKeyOf,
  MODERATOR_ROLES,
  type NotificationType,
} from './notification-types.js';
import { Notification } from './notification.entity.js';
import type {
  NotificationsQuery,
  UpdateNotificationSettingsInput,
} from './notification.schemas.js';
import {
  type NotificationPage,
  type NotificationSettingsView,
  type NotificationView,
  UNREAD_COUNT_LIMIT,
  type UnreadCount,
} from './notification.views.js';

/** What happened, for `notify()`: ids only. */
export interface NotifyInput {
  type: NotificationType;
  /** Whom to tell: an actor. Only a person with an account here gets a row. */
  recipientActorId: string;
  /** Who did it. */
  actorId: string;
  postId?: string | null;
  commentId?: string | null;
  /** The group, for the group types. */
  groupId?: string | null;
  /** What happened, such as `like:{actorId}:{postId}`: told once, and what `unnotify()` takes back. */
  sourceKey: string;
  /** The activity's id, when it came from another server. */
  activityUri?: string | null;
  /** For `post_failed`. */
  failedPost?: { text: string | null; reason: string };
}

/**
 * Emitted once a notification is written, for what tells the person
 * elsewhere: Web Push queues it for their browsers.
 */
export const NOTIFICATION_EVENTS = { created: 'notification.created' } as const;
export interface NotificationEvent {
  userId: string;
  notificationId: string;
}

/** A row is unread past the person's marker and not opened on its own. */
const UNREAD = `n.read_at IS NULL AND (s.read_upto IS NULL OR n.id > s.read_upto)`;

/**
 * Whether the reader (their actor id in `actor`, a query parameter) sees the
 * row `n`: a request to join is for who moderates the group now (for a
 * group of another server, as it said last), so one who
 * stopped neither sees nor counts it; one about a post or comment deleted
 * since is for nobody, even while its row is still there.
 */
const shownTo = (actor: string) =>
  `NOT EXISTS (
     SELECT 1 FROM posts gone
     WHERE gone.id IN (n.post_id, n.comment_id) AND gone.deleted_at IS NOT NULL
   ) AND (n.type <> 'group_join_request' OR EXISTS (
     SELECT 1 FROM group_members m
     WHERE m.group_actor_id = n.group_id AND m.member_actor_id = ${actor}
       AND m.status = 'active'
       AND COALESCE(m.origin_role, m.role) IN (${MODERATOR_ROLES.map((role) => `'${role}'`).join(', ')})
   ))`;

/** The start of a post's text in a notification, in characters. */
const EXCERPT_LENGTH = 100;

/** Friendship is shown on these: their buttons follow where the two stand now. */
const FRIEND_TYPES: ReadonlySet<NotificationType> = new Set([
  'friend_request',
  'friend_accepted',
]);

const notificationNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'NOTIFICATION_NOT_FOUND',
    'errors.notifications.notFound',
  );

interface LatestRow {
  id: string;
  group_key: string;
  type: NotificationType;
  post_id: string | null;
  comment_id: string | null;
  group_id: string | null;
  created_at: Date;
  failed_post_text: string | null;
  failure: string | null;
  /** The wall of `post_id`'s post. */
  wall_id: string | null;
}

interface MemberRow {
  group_key: string;
  actor_id: string;
  unread: boolean;
}

/**
 * Notifications of the people of this server: written when other modules'
 * events say something happened (`notify()`), taken back when it's undone
 * (`unnotify()`), and listed, counted and read by their recipient.
 */
@Injectable()
export class NotificationsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(Notification)
    private readonly notifications: Repository<Notification>,
    @InjectRepository(NotificationSettings)
    private readonly settingsRepo: Repository<NotificationSettings>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Post) private readonly posts: Repository<Post>,
    @InjectRepository(Follow) private readonly follows: Repository<Follow>,
    private readonly profiles: ProfilesService,
    private readonly activity: ActivityLog,
    private readonly live: NotificationStream,
    private readonly events: EventEmitter2,
    private readonly accounts: UsersService,
  ) {}

  /**
   * Tells the recipient, if they are a person of this server (someone on
   * another server is told by their own), it isn't their own doing (but for
   * `post_failed`), they
   * haven't turned the type off, and they may read the post it's about.
   * The same `sourceKey` is told once. The new row's id, or null.
   *
   * `current` says whether what happened still stands (the request still
   * waits, the post is still there). Asked once the row is written: what
   * was undone before then is taken back here, what's undone after finds
   * the row for `unnotify()`. So a quick undo never leaves a notification.
   * `undo` takes it back when it may have been done again since: the row
   * is then the new one's (`unnotifyLike()`).
   */
  async notify(
    input: NotifyInput,
    {
      current,
      undo,
    }: { current?: () => Promise<boolean>; undo?: () => Promise<void> } = {},
  ): Promise<string | null> {
    if (
      input.actorId === input.recipientActorId &&
      input.type !== 'post_failed'
    )
      return null;
    const recipient = await this.users.findOneBy({
      actorId: input.recipientActorId,
      disabledAt: IsNull(),
    });
    if (!recipient) return null;
    const settings = await this.settingsRepo.findOneBy({
      userId: recipient.id,
    });
    if (
      input.type !== 'post_failed' &&
      settings?.mutedTypes.includes(input.type)
    )
      return null;
    if (input.postId && !(await this.canRead(input.postId, recipient.actorId)))
      return null;

    const id = newId();
    const { raw } = await this.notifications
      .createQueryBuilder()
      .insert()
      .values({
        id,
        recipientUserId: recipient.id,
        type: input.type,
        actorId: input.actorId,
        postId: input.postId ?? null,
        commentId: input.commentId ?? null,
        groupId: input.groupId ?? null,
        groupKey: groupKeyOf(
          input.type,
          input.commentId ?? input.postId ?? null,
          id,
        ),
        sourceKey: input.sourceKey,
        activityUri: input.activityUri ?? null,
        failedPostText: input.failedPost?.text ?? null,
        failure: input.failedPost?.reason ?? null,
      })
      .orIgnore()
      .returning('id')
      .execute();
    if ((raw as unknown[]).length === 0) return null;
    if (current && !(await current())) {
      // A count asked meanwhile may have seen the row: its tabs count again.
      if (undo) await undo();
      else await this.takeBack('id = :id', { id });
      if (!undo || !(await this.notifications.existsBy({ id }))) return null;
    }
    await this.live.publish(recipient.id, { event: 'notification', id });
    this.events.emit(NOTIFICATION_EVENTS.created, {
      userId: recipient.id,
      notificationId: id,
    } satisfies NotificationEvent);
    return id;
  }

  /** Takes back what `sourceKey` told, from everyone it told: a like taken back, a request withdrawn. */
  async unnotify(sourceKey: string): Promise<void> {
    await this.takeBack('source_key = :sourceKey', { sourceKey });
  }

  /**
   * Takes back what a like told (`sourceKey`), unless its actor likes the
   * post or comment again by now. Liked again before this ran, the new
   * like found the old row and told nothing (a `sourceKey` is told once):
   * that row is the new like's notification now, so it stays.
   */
  async unnotifyLike(
    sourceKey: string,
    { postId, actorId }: { postId: string; actorId: string },
  ): Promise<void> {
    await this.takeBack(
      `source_key = :sourceKey AND NOT EXISTS (
         SELECT 1 FROM post_likes l WHERE l.post_id = :postId AND l.actor_id = :actorId
       )`,
      { sourceKey, postId, actorId },
    );
  }

  /** As `unnotifyLike()`, for a reaction to a comment. */
  async unnotifyReaction(
    sourceKey: string,
    { postId, actorId }: { postId: string; actorId: string },
  ): Promise<void> {
    await this.takeBack(
      `source_key = :sourceKey AND NOT EXISTS (
         SELECT 1 FROM post_reactions r WHERE r.post_id = :postId AND r.actor_id = :actorId
       )`,
      { sourceKey, postId, actorId },
    );
  }

  /** Takes back everything told about a post: it was deleted. */
  async unnotifyPost(postId: string): Promise<void> {
    await this.takeBack('post_id = :postId', { postId });
  }

  /** Takes back everything told about a comment: it was deleted. */
  async unnotifyComment(commentId: string): Promise<void> {
    await this.takeBack('comment_id = :commentId', { commentId });
  }

  /** Deletes the rows, and tells their recipients' open tabs to count again. */
  private async takeBack(
    where: string,
    parameters: Record<string, string>,
  ): Promise<void> {
    const { raw } = await this.notifications
      .createQueryBuilder()
      .delete()
      .where(where, parameters)
      .returning('recipient_user_id')
      .execute();
    const recipients = new Set(
      (raw as { recipient_user_id: string }[]).map(
        (row) => row.recipient_user_id,
      ),
    );
    for (const userId of recipients)
      await this.live.publish(userId, { event: 'removed' });
  }

  /**
   * The user's notifications, grouped (`groupKeyOf`), the groups with the
   * latest notification first.
   */
  async list(
    user: User,
    {
      cursor,
      limit,
      types,
    }: Pick<NotificationsQuery, 'cursor' | 'types'> & {
      limit: number;
    },
  ): Promise<NotificationPage> {
    const latest = await this.latestRows(user, {
      types: types ?? null,
      groupKey: null,
      cursor: cursor ?? null,
      limit: limit + 1,
    });
    const page = latest.slice(0, limit);
    return {
      items: await this.views(user, page),
      nextCursor: latest.length > limit ? page[page.length - 1].id : null,
    };
  }

  /** The line of the list `id` is in now, or null when it's gone. */
  async viewOf(user: User, id: string): Promise<NotificationView | null> {
    return (await this.lineOf(user, id))?.view ?? null;
  }

  /** `viewOf()`, with the key of its group. */
  async lineOf(
    user: User,
    id: string,
  ): Promise<{ view: NotificationView; groupKey: string } | null> {
    const row = await this.notifications.findOne({
      select: { groupKey: true },
      where: { id, recipientUserId: user.id },
    });
    if (!row) return null;
    const latest = await this.latestRows(user, {
      types: null,
      groupKey: row.groupKey,
      cursor: null,
      limit: 1,
    });
    const [view] = await this.views(user, latest);
    return view ? { view, groupKey: row.groupKey } : null;
  }

  /**
   * The user's stream (`GET /notifications/stream`) until `endsAt`: each new
   * notification as the line it's now in, and what another tab read or
   * dismissed.
   */
  stream(user: User, endsAt: number): ReadableStream<string> {
    const generation = user.sessionGeneration;
    return this.live.stream(
      user.id,
      endsAt,
      async (event: StreamEvent) => {
        if (event.event !== 'notification') {
          const { event: name, ...data } = event;
          return sseMessage(name, data);
        }
        const view = await this.viewOf(user, event.id);
        return view && sseMessage('notification', view);
      },
      {
        generation,
        stillValid: () => this.accounts.isSessionCurrent(user.id, generation),
      },
    );
  }

  /**
   * Ends the person's open streams of sign-ins before `generation`, on
   * every instance (blocked or banned).
   */
  endStreams(userId: string, generation: number): Promise<void> {
    return this.live.endFor(userId, generation);
  }

  /** Unread lines of the list (a group counts once), at most UNREAD_COUNT_LIMIT. */
  async unreadCount(user: User): Promise<UnreadCount> {
    const [{ count }] = await this.db.query<{ count: number }[]>(
      `SELECT count(*)::int AS count FROM (
         SELECT DISTINCT n.group_key
         FROM notifications n
         LEFT JOIN notification_settings s ON s.user_id = n.recipient_user_id
         WHERE n.recipient_user_id = $1 AND ${UNREAD} AND ${shownTo('$3')}
         LIMIT $2
       ) unread`,
      [user.id, UNREAD_COUNT_LIMIT, user.actorId],
    );
    return { count };
  }

  /** Reads the notification's group, up to it: what came after stays unread. */
  async read(user: User, id: string): Promise<void> {
    const groupKey = await this.groupKeyOf(user, id);
    await this.notifications
      .createQueryBuilder()
      .update()
      .set({ readAt: () => 'now()' })
      .where('recipient_user_id = :userId', { userId: user.id })
      .andWhere('group_key = :groupKey', { groupKey })
      .andWhere('id <= :id', { id })
      .andWhere('read_at IS NULL')
      .execute();
    this.activity.record('notification.read', {
      userId: user.id,
      actorId: user.actorId,
    });
    await this.live.publish(user.id, { event: 'read', id });
  }

  /**
   * Everything up to `upTo` is read. A marker never moves back. It lands on
   * the person's newest notification at or before `upTo`, not on `upTo`
   * itself: an id from the future would otherwise mark what comes later read,
   * for good. With no such notification there is nothing to mark.
   */
  async readAll(user: User, upTo: string): Promise<void> {
    const rows = await this.db.query<{ read_upto: string }[]>(
      `INSERT INTO notification_settings (user_id, read_upto)
       SELECT $1, n.id FROM notifications n
       WHERE n.recipient_user_id = $1 AND n.id <= $2
       ORDER BY n.id DESC
       LIMIT 1
       ON CONFLICT (user_id) DO UPDATE
       SET read_upto = GREATEST(notification_settings.read_upto, EXCLUDED.read_upto),
           updated_at = now()
       RETURNING read_upto`,
      [user.id, upTo],
    );
    this.activity.record('notification.read_all', {
      userId: user.id,
      actorId: user.actorId,
    });
    if (rows.length > 0) {
      await this.live.publish(user.id, {
        event: 'read',
        upTo: rows[0].read_upto,
      });
    }
  }

  /** Removes the notification's group from the list, up to it. */
  async dismiss(user: User, id: string): Promise<void> {
    const groupKey = await this.groupKeyOf(user, id);
    await this.notifications
      .createQueryBuilder()
      .delete()
      .where('recipient_user_id = :userId', { userId: user.id })
      .andWhere('group_key = :groupKey', { groupKey })
      .andWhere('id <= :id', { id })
      .execute();
    this.activity.record('notification.dismissed', {
      userId: user.id,
      actorId: user.actorId,
    });
    // Gone from the list: the other tabs take the line off theirs too.
    await this.live.publish(user.id, { event: 'dismissed', id });
  }

  async settings(user: User): Promise<NotificationSettingsView> {
    const row = await this.settingsRepo.findOneBy({ userId: user.id });
    return { mutedTypes: row?.mutedTypes ?? [] };
  }

  async updateSettings(
    user: User,
    { mutedTypes }: UpdateNotificationSettingsInput,
  ): Promise<NotificationSettingsView> {
    await this.settingsRepo
      .createQueryBuilder()
      .insert()
      .values({ userId: user.id, mutedTypes })
      .orUpdate(['muted_types', 'updated_at'], ['user_id'])
      .execute();
    this.activity.record('notification.settings_updated', {
      userId: user.id,
      actorId: user.actorId,
    });
    return { mutedTypes };
  }

  /** The latest row of each group, the latest first. */
  private latestRows(
    user: User,
    {
      types,
      groupKey,
      cursor,
      limit,
    }: {
      types: NotificationType[] | null;
      groupKey: string | null;
      cursor: string | null;
      limit: number;
    },
  ): Promise<LatestRow[]> {
    return this.db.query<LatestRow[]>(
      `SELECT * FROM (
         SELECT DISTINCT ON (n.group_key) n.id, n.group_key, n.type, n.post_id, n.comment_id, n.group_id,
           n.created_at, n.failed_post_text, n.failure, p.wall_actor_id AS wall_id
         FROM notifications n
         LEFT JOIN posts p ON p.id = n.post_id
         WHERE n.recipient_user_id = $1
           AND ($2::text[] IS NULL OR n.type = ANY($2))
           AND ($3::text IS NULL OR n.group_key = $3)
           AND ${shownTo('$6')}
         ORDER BY n.group_key, n.id DESC
       ) latest
       WHERE $4::uuid IS NULL OR id < $4
       ORDER BY id DESC
       LIMIT $5`,
      [user.id, types, groupKey, cursor, limit, user.actorId],
    );
  }

  private async groupKeyOf(user: User, id: string): Promise<string> {
    const row = await this.notifications.findOne({
      select: { groupKey: true },
      where: { id, recipientUserId: user.id },
    });
    if (!row) throw notificationNotFound();
    return row.groupKey;
  }

  /** Whether the post is there and `actorId` may read it (`whereVisible`). */
  private canRead(postId: string, actorId: string): Promise<boolean> {
    return whereVisible(
      this.posts.createQueryBuilder('post').where('post.id = :postId', {
        postId,
      }),
      'post',
      actorId,
    ).getExists();
  }

  private async views(
    user: User,
    latest: LatestRow[],
  ): Promise<NotificationView[]> {
    if (latest.length === 0) return [];
    const members = await this.db.query<MemberRow[]>(
      `SELECT n.group_key, n.actor_id, ${UNREAD} AS unread
       FROM notifications n
       LEFT JOIN notification_settings s ON s.user_id = n.recipient_user_id
       WHERE n.recipient_user_id = $1 AND n.group_key = ANY($2)
       ORDER BY n.id DESC`,
      [user.id, latest.map((row) => row.group_key)],
    );
    const groups = new Map<string, { actorIds: string[]; unread: boolean }>();
    for (const member of members) {
      const group = groups.get(member.group_key) ?? {
        actorIds: [],
        unread: false,
      };
      if (!group.actorIds.includes(member.actor_id))
        group.actorIds.push(member.actor_id);
      group.unread ||= member.unread;
      groups.set(member.group_key, group);
    }
    // A line taken back since the first query (a request withdrawn) isn't shown.
    const page = latest.filter((row) => groups.has(row.group_key));

    const postIds = page.flatMap((row) => (row.post_id ? [row.post_id] : []));
    const friendIds = page
      .filter((row) => FRIEND_TYPES.has(row.type))
      .map((row) => groups.get(row.group_key)!.actorIds[0]);
    const commentIds = page.flatMap((row) =>
      row.comment_id ? [row.comment_id] : [],
    );
    // For a reaction: the emoji of who reacted last, as it is now.
    const reacted = page.flatMap((row) =>
      row.type === 'reaction' && row.comment_id
        ? [
            {
              postId: row.comment_id,
              actorId: groups.get(row.group_key)!.actorIds[0],
            },
          ]
        : [],
    );
    const [actors, posts, comments, friendships, emoji] = await Promise.all([
      this.profiles.summaries(
        page.flatMap((row) => [
          ...groups.get(row.group_key)!.actorIds.slice(0, 3),
          ...(row.group_id ? [row.group_id] : []),
          ...(row.wall_id ? [row.wall_id] : []),
        ]),
      ),
      this.readablePosts(postIds, user.actorId),
      this.liveComments(commentIds),
      this.friendships(user.actorId, friendIds),
      this.emojiOf(reacted),
    ]);
    const sharedWords = await this.sharedWords(
      [...posts.values()],
      user.actorId,
    );

    return page.flatMap((row): NotificationView[] => {
      const group = groups.get(row.group_key)!;
      const post = row.post_id ? posts.get(row.post_id) : null;
      const wall = row.wall_id ? actors.get(row.wall_id) : null;
      // A post deleted or hidden since: its notification isn't shown.
      if (post === undefined || wall === undefined) return [];
      // The same for a comment (its post's readability was checked above).
      const comment = row.comment_id ? comments.get(row.comment_id) : null;
      if (comment === undefined) return [];
      const shown = group.actorIds
        .slice(0, 3)
        .flatMap((id) => actors.get(id) ?? []);
      if (shown.length === 0) return [];
      return [
        {
          id: row.id,
          type: row.type,
          actors: shown,
          actorCount: group.actorIds.length,
          post: post &&
            wall && {
              id: post.id,
              excerpt:
                excerptOf(post.contentSource) ||
                (sharedWords.get(post.id) ?? ''),
              wall,
            },
          comment: comment && {
            id: comment.id,
            excerpt: excerptOf(comment.contentSource),
          },
          group: (row.group_id && actors.get(row.group_id)) || null,
          friendship: FRIEND_TYPES.has(row.type)
            ? (friendships.get(group.actorIds[0]) ?? 'none')
            : null,
          emoji:
            row.type === 'reaction' && row.comment_id
              ? (emoji.get(`${row.comment_id} ${group.actorIds[0]}`) ?? null)
              : null,
          failedPost: row.failure
            ? { text: row.failed_post_text, reason: row.failure }
            : null,
          read: !group.unread,
          createdAt: row.created_at,
        },
      ];
    });
  }

  /** The emoji each reacted to each comment with now, by `{postId} {actorId}`. */
  private async emojiOf(
    pairs: { postId: string; actorId: string }[],
  ): Promise<Map<string, string>> {
    if (pairs.length === 0) return new Map();
    const rows = await this.db.query<
      { post_id: string; actor_id: string; emoji: string }[]
    >(
      `SELECT r.post_id, r.actor_id, r.emoji
         FROM post_reactions r
         JOIN unnest($1::uuid[], $2::uuid[]) AS p(post_id, actor_id)
           ON p.post_id = r.post_id AND p.actor_id = r.actor_id`,
      [pairs.map((pair) => pair.postId), pairs.map((pair) => pair.actorId)],
    );
    return new Map(
      rows.map((row) => [`${row.post_id} ${row.actor_id}`, row.emoji]),
    );
  }

  /** The posts `actorId` may read, of these. */
  private async readablePosts(
    ids: string[],
    actorId: string,
  ): Promise<Map<string, Post>> {
    if (ids.length === 0) return new Map();
    const rows = await whereVisible(
      this.posts
        .createQueryBuilder('post')
        .where('post.id IN (:...ids)', { ids: [...new Set(ids)] }),
      'post',
      actorId,
    ).getMany();
    return new Map(rows.map((row) => [row.id, row]));
  }

  /**
   * For shares without words of their own, the start of the text of the post
   * they share, when `actorId` may read it: what a like of such a share is about.
   */
  private async sharedWords(
    posts: Post[],
    actorId: string,
  ): Promise<Map<string, string>> {
    const wordless = posts.filter(
      (post) => post.sharedPostId && !excerptOf(post.contentSource),
    );
    const originals = await this.readablePosts(
      wordless.map((post) => post.sharedPostId!),
      actorId,
    );
    return new Map(
      wordless.flatMap((post) => {
        const original = originals.get(post.sharedPostId!);
        return original ? [[post.id, excerptOf(original.contentSource)]] : [];
      }),
    );
  }

  /** The comments of these ids that are still there. */
  private async liveComments(ids: string[]): Promise<Map<string, Post>> {
    if (ids.length === 0) return new Map();
    const rows = await this.posts.findBy({
      id: In([...new Set(ids)]),
      deletedAt: IsNull(),
    });
    return new Map(rows.map((row) => [row.id, row]));
  }

  /** Where `actorId` stands with each of `others`. */
  private async friendships(
    actorId: string,
    others: string[],
  ): Promise<Map<string, Friendship>> {
    if (others.length === 0) return new Map();
    const rows = await this.follows.find({
      where: [
        { followerActorId: actorId, followedActorId: In(others) },
        { followerActorId: In(others), followedActorId: actorId },
      ],
    });
    return new Map(
      others.map((other) => [
        other,
        friendshipOf(
          rows.find(
            (row) =>
              row.followerActorId === actorId && row.followedActorId === other,
          ) ?? null,
          rows.find(
            (row) =>
              row.followerActorId === other && row.followedActorId === actorId,
          ) ?? null,
        ),
      ]),
    );
  }
}

/** The start of a post's text, on one line, cut at EXCERPT_LENGTH characters. */
export function excerptOf(text: string | null): string {
  const chars = Array.from((text ?? '').replace(/\s+/g, ' ').trim());
  return chars.length > EXCERPT_LENGTH
    ? `${chars.slice(0, EXCERPT_LENGTH).join('').trimEnd()}…`
    : chars.join('');
}
