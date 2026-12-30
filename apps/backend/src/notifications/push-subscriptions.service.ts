import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { OnEvent } from '@nestjs/event-emitter';
import { I18nService } from '@nestjs/i18n';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, In, Repository } from 'typeorm';
import { PostgresRefreshTokenStore } from '../auth/refresh-token.store.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import { isUniqueViolation } from '../common/database-errors.js';
import { newId } from '../common/ids.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import {
  INVITED_ELSEWHERE,
  INVITED_TO_GROUP,
  UNREAD_ELSEWHERE,
  UNREAD_IN_GROUP,
} from '../group-chats/group-unread.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import { activeAccountWhere } from '../users/account-state.js';
import { User } from '../users/user.entity.js';
import { NotificationSettings } from './notification-settings.entity.js';
import type { NotificationType } from './notification-types.js';
import type { NotificationView } from './notification.views.js';
import {
  NOTIFICATION_EVENTS,
  type NotificationEvent,
  NotificationsService,
} from './notifications.service.js';
import {
  actorName,
  messageBodyKey,
  messagePush,
  pathOf,
  pushBodyKey,
  type PushMessage,
} from './push-message.js';
import { PushSubscription } from './push-subscription.entity.js';
import type { PushSubscriptionInput } from './push-subscription.schemas.js';
import { topicOf, WebPushService } from './web-push.service.js';

export const PUSH_QUEUE = 'push';

/** What a push of a group chat is made from, and checked by again. */
export interface GroupPushSource {
  chatId: string;
  /** Null: an invitation to the chat. */
  messageId: string | null;
  /** Who wrote, or invites; null for someone who can't be read here. */
  senderActorId: string | null;
}

/**
 * What a message's push is made from: ids only. The queue holds nothing of
 * the message itself, not even which one it was.
 */
export interface MessagePushSource {
  conversationId: string;
  /** Who wrote. */
  senderActorId: string;
  /** A chat request (its first message), not a message of a chat. */
  request: boolean;
}

/** One notification for one device (a browser, or the phone app), or one new message for one. */
export type PushJob =
  | { notificationId: string; subscriptionId: string }
  | {
      group: GroupPushSource & { preferenceId: string };
      userId: string;
      subscriptionId: string;
    }
  | { message: MessagePushSource; userId: string; subscriptionId: string };

/**
 * What became of a queued push, which PushProcessor logs: sent; not needed
 * (its subscription or notification gone, or the notification read); dropped
 * with its subscription, for a sign-in that ended or an account disabled
 * (`ended`) or a device that unsubscribed (`gone`); or refused by the push
 * service. One to try again later is thrown instead.
 */
export type PushDelivery = 'sent' | 'unneeded' | 'ended' | 'gone' | 'refused';

/**
 * Refused sends in a row after which a subscription is dropped. A push
 * service that is busy or down (`retry`) doesn't count: the subscription is
 * still good when it's back.
 */
const MAX_FAILURES = 5;

/**
 * Pushed with `Urgency: high`: someone waits for an answer. A message
 * always is.
 */
const URGENT: ReadonlySet<NotificationType> = new Set(['friend_request']);

/** Thrown for the queue to try again later. */
class PushRetry extends Error {}

/**
 * Web Push subscriptions of browsers and of the phone app, one per sign-in,
 * and sending them each new notification and each new encrypted message
 * through a queue in Redis: the request that caused it never waits on a
 * push service.
 */
@Injectable()
export class PushSubscriptionsService {
  private readonly logger = new Logger('Notifications');

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(PushSubscription)
    private readonly subscriptions: Repository<PushSubscription>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(NotificationSettings)
    private readonly settings: Repository<NotificationSettings>,
    @InjectQueue(PUSH_QUEUE) private readonly queue: Queue<PushJob>,
    private readonly webPush: WebPushService,
    private readonly notifications: NotificationsService,
    private readonly conversations: ConversationsService,
    private readonly profiles: ProfilesService,
    private readonly sessions: PostgresRefreshTokenStore,
    private readonly i18n: I18nService,
    private readonly clock: Clock,
    private readonly activity: ActivityLog,
    private readonly urls: InstanceUrls,
  ) {}

  /**
   * This sign-in's browser or phone takes push: replaces what the sign-in
   * or the device had subscribed before.
   */
  async subscribe(
    user: User,
    familyId: string | undefined,
    input: Pick<PushSubscriptionInput, 'endpoint' | 'keys'>,
  ): Promise<void> {
    if (!this.webPush.enabled)
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'PUSH_DISABLED',
        'errors.notifications.pushDisabled',
      );
    if (
      !familyId ||
      !(await this.sessions.isFamilyActive(
        familyId,
        new Date(this.clock.now()),
      ))
    )
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_ENDED',
        'errors.auth.sessionEnded',
      );
    if (!this.webPush.acceptsEndpoint(input.endpoint))
      throw new AppException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'PUSH_ENDPOINT_UNSUPPORTED',
        'errors.notifications.pushEndpointUnsupported',
      );
    const binding = {
      userId: user.id,
      sessionFamilyId: familyId,
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
    };
    // Tabs opening together send it at once: they can all find none here
    // and all insert. The first one stores it, the others break a unique
    // key then and look once more, finding the first one's.
    for (let attempt = 1; ; attempt++) {
      // The app sends it again at each start: the same one changes nothing.
      if (await this.subscriptions.existsBy(binding)) return;
      try {
        await this.db.transaction(async (manager) => {
          await manager
            .createQueryBuilder()
            .delete()
            .from(PushSubscription)
            .where(
              '(endpoint = :endpoint OR session_family_id = :sessionFamilyId)',
            )
            // Stored meanwhile by another request: kept, not replaced.
            .andWhere(
              'NOT (user_id = :userId AND endpoint = :endpoint AND session_family_id = :sessionFamilyId AND p256dh = :p256dh AND auth = :auth)',
            )
            .setParameters(binding)
            .execute();
          await manager.insert(PushSubscription, { id: newId(), ...binding });
        });
        break;
      } catch (error) {
        if (
          attempt > 1 ||
          !isUniqueViolation(
            error,
            'push_subscriptions_endpoint_key',
            'push_subscriptions_session_family_id_key',
          )
        )
          throw error;
      }
    }
    this.activity.record('push.subscribed', {
      userId: user.id,
      sessionId: familyId,
    });
  }

  /** The device stops taking push (turned off here, or signing out). */
  async unsubscribe(user: User, endpoint: string): Promise<void> {
    const { affected } = await this.subscriptions.delete({
      userId: user.id,
      endpoint,
    });
    if (affected)
      this.activity.record('push.unsubscribed', { userId: user.id });
  }

  /** Queues a new notification for each of the person's browsers. Never throws. */
  @OnEvent(NOTIFICATION_EVENTS.created)
  async enqueue({ userId, notificationId }: NotificationEvent): Promise<void> {
    await this.queueFor(userId, notificationId, (subscriptionId) => ({
      notificationId,
      subscriptionId,
    }));
  }

  /**
   * Queues the push of the new message `messageId` (or of the chat request
   * it opens) for each of the person's browsers, unless they turned
   * messages' pushes off. Never throws.
   */
  async enqueueMessage(
    userId: string,
    messageId: string,
    message: MessagePushSource,
  ): Promise<void> {
    await this.queueFor(
      userId,
      messageId,
      (subscriptionId) => ({ message, userId, subscriptionId }),
      async () => {
        const settings = await this.settings.findOneBy({ userId });
        return !settings?.mutedTypes.includes('message');
      },
    );
  }

  /**
   * Queues the push of a new message in a group chat, or of an invitation
   * to one, for the browsers of the people it is for. Never throws.
   */
  async enqueueGroup(
    group: GroupPushSource,
    to: { userId: string; preferenceId: string }[],
  ): Promise<void> {
    if (!this.webPush.enabled || to.length === 0) return;
    try {
      const targets = await this.subscriptions.find({
        select: { id: true, userId: true },
        where: { userId: In(to.map(({ userId }) => userId)) },
      });
      if (targets.length === 0) return;
      const preferences = new Map(
        to.map(({ userId, preferenceId }) => [userId, preferenceId]),
      );
      await this.queue.addBulk(
        targets.map(({ id: subscriptionId, userId }) => ({
          name: 'push',
          data: {
            group: { ...group, preferenceId: preferences.get(userId)! },
            userId,
            subscriptionId,
          },
          opts: {
            jobId: `${group.messageId ?? preferences.get(userId)}_${subscriptionId}`,
          },
        })),
      );
    } catch (error) {
      this.logger.error(
        'Queueing a push failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * Whether the member still wants it when it goes out: in the chat, not
   * read yet, messages' pushes on, and the chat not muted, nor muted and
   * unmuted since. An invitation: while it waits for their answer.
   */
  private async groupWanted(
    userId: string,
    group: Pick<GroupPushSource, 'chatId' | 'messageId'> & {
      preferenceId: string;
    },
  ): Promise<boolean> {
    const rows = await this.db.query<unknown[]>(
      `SELECT 1 FROM users u
         JOIN group_chat_members m ON m.actor_id = u.actor_id AND m.chat_id = $3
         LEFT JOIN notification_settings s ON s.user_id = u.id
        WHERE u.id = $1 AND m.preference_id = $5 AND NOT m.muted
          AND CASE WHEN $4::uuid IS NULL
                THEN EXISTS (SELECT 1 FROM group_chats c WHERE ${INVITED_TO_GROUP} AND $2::timestamptz IS NOT NULL)
                ELSE EXISTS (SELECT 1 FROM group_chat_messages g WHERE g.id = $4 AND ${UNREAD_IN_GROUP}) END
          AND NOT ('message' = ANY(COALESCE(s.muted_types, '{}'::text[])))
       UNION ALL
       SELECT 1 FROM users u
         JOIN remote_group_chats r ON r.actor_id = u.actor_id AND r.chat_id = $3
         LEFT JOIN notification_settings s ON s.user_id = u.id
        WHERE u.id = $1 AND r.preference_id = $5
          -- Which of a chat's messages are read is known to its server alone.
          AND CASE WHEN $4::uuid IS NULL THEN ${INVITED_ELSEWHERE} ELSE ${UNREAD_ELSEWHERE} END
          AND NOT ('message' = ANY(COALESCE(s.muted_types, '{}'::text[])))`,
      [
        userId,
        new Date(this.clock.now()),
        group.chatId,
        group.messageId,
        group.preferenceId,
      ],
    );
    return rows.length > 0;
  }

  /**
   * One job per browser of the person's, for what `about` (a notification
   * or a message) tells; none when `wanted` says no. Never throws.
   */
  private async queueFor(
    userId: string,
    about: string,
    job: (subscriptionId: string) => PushJob,
    wanted: () => Promise<boolean> = async () => true,
  ): Promise<void> {
    if (!this.webPush.enabled) return;
    try {
      const targets = await this.subscriptions.find({
        select: { id: true },
        where: { userId },
      });
      if (targets.length === 0 || !(await wanted())) return;
      await this.queue.addBulk(
        targets.map(({ id: subscriptionId }) => ({
          name: 'push',
          data: job(subscriptionId),
          // Queued once, however often this runs.
          opts: { jobId: `${about}_${subscriptionId}` },
        })),
      );
    } catch (error) {
      this.logger.error(
        'Queueing a push failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * Sends one queued push. Nothing goes to a sign-in that has ended or an
   * account that's disabled (the subscription is dropped then), nor for a
   * notification read or gone meanwhile. Throws to be tried again later.
   */
  async deliver(job: PushJob): Promise<PushDelivery> {
    const target = await this.subscriptions.findOneBy({
      id: job.subscriptionId,
    });
    if (!target) return 'unneeded';
    // Banned or blocked: nothing reaches the device until the block ends.
    const user = await this.users.findOneBy(
      activeAccountWhere(new Date(this.clock.now()), { id: target.userId }),
    );
    if (
      !user ||
      !(await this.sessions.isFamilyActive(
        target.sessionFamilyId,
        new Date(this.clock.now()),
      ))
    ) {
      await this.subscriptions.delete({ id: target.id });
      return 'ended';
    }
    let message: PushMessage;
    let urgent: boolean;
    if ('group' in job) {
      if (
        job.userId !== user.id ||
        !(await this.groupWanted(user.id, job.group))
      )
        return 'unneeded';
      message = await this.groupPush(user, job.group);
      urgent = true;
    } else if ('message' in job) {
      // A message is for one person: never to a browser that isn't theirs.
      if (job.userId !== user.id) return 'unneeded';
      message = await this.messagePush(user, job.message);
      urgent = true;
    } else {
      const line = await this.notifications.lineOf(user, job.notificationId);
      if (!line || line.view.read) return 'unneeded';
      message = await this.message(user, line.view, line.groupKey);
      urgent = URGENT.has(line.view.type);
    }
    // One topic per tag: a newer push replaces one not yet received. Each
    // device has its own: the push service reads it, and the same one on two
    // devices would tell it whose people are in a chat together.
    const outcome = await this.webPush.send(target, JSON.stringify(message), {
      topic: topicOf(`${target.id}:${message.tag}`),
      urgent,
    });
    if (outcome === 'sent') {
      await this.subscriptions.update(
        { id: target.id },
        { lastSuccessAt: () => 'now()', failureCount: 0 },
      );
      return 'sent';
    }
    if (outcome === 'retry')
      throw new PushRetry('The push service will take it later');
    if (outcome === 'gone') {
      await this.subscriptions.delete({ id: target.id });
      return 'gone';
    }
    await this.countFailure(target.id);
    return 'refused';
  }

  /**
   * One more refusal in a row; the last one allowed drops the subscription.
   * Counted in the database, not from the row read before sending: another
   * push to the same browser may have gone through meanwhile and started
   * the count again.
   */
  private async countFailure(id: string): Promise<void> {
    const { raw } = await this.subscriptions
      .createQueryBuilder()
      .update()
      .set({ failureCount: () => 'failure_count + 1' })
      .where({ id })
      .returning('failure_count')
      .execute();
    const [row] = raw as { failure_count: number }[];
    if (!row || row.failure_count < MAX_FAILURES) return;
    // Only if no success has started the count again since.
    await this.subscriptions
      .createQueryBuilder()
      .delete()
      .where({ id })
      .andWhere('failure_count >= :max', { max: MAX_FAILURES })
      .execute();
  }

  /** In the person's language: who in the title, what in the body. */
  private async message(
    user: User,
    view: NotificationView,
    groupKey: string,
  ): Promise<PushMessage> {
    const locale = user.locale;
    const bannedName = this.bannedName(user);
    const first = view.actors[0];
    const name = first ? actorName(first, bannedName) : '?';
    const group = view.group ? actorName(view.group, bannedName) : '';
    const others = view.actorCount - 1;
    const title =
      view.type === 'group_join_approved'
        ? group
        : view.type === 'post_failed'
          ? this.i18n.translate('notifications.push.postFailed', { locale })
          : others > 0
            ? this.i18n.translate('notifications.push.others', {
                locale,
                args: { name, count: others },
              })
            : name;
    const body = this.i18n.translate(
      `notifications.push.body.${pushBodyKey(view)}`,
      {
        locale,
        args: { group, emoji: view.emoji ?? '' },
      },
    );
    return {
      id: view.id,
      type: view.type,
      title: String(title),
      body: String(body),
      url: pathOf(view, user.actorId, this.urls.domain),
      tag: groupKey,
      unread: await this.unread(user),
    };
  }

  /** In the person's language: who wrote in the title, one fixed line in the body. */
  private async messagePush(
    user: User,
    { conversationId, senderActorId, request }: MessagePushSource,
  ): Promise<PushMessage> {
    const senders = await this.profiles.summaries([senderActorId]);
    const body = this.i18n.translate(
      `notifications.push.${messageBodyKey(request)}`,
      { locale: user.locale },
    );
    return messagePush({
      conversationId,
      sender: senders.get(senderActorId),
      body: String(body),
      unread: await this.unread(user),
      bannedName: this.bannedName(user),
    });
  }

  private async groupPush(
    user: User,
    { chatId, messageId, senderActorId }: GroupPushSource,
  ): Promise<PushMessage> {
    const senders = await this.profiles.summaries([senderActorId ?? []].flat());
    return messagePush({
      conversationId: chatId,
      group: true,
      sender: senderActorId ? senders.get(senderActorId) : undefined,
      body: String(
        this.i18n.translate(
          messageId === null
            ? 'notifications.push.groupInvitation'
            : 'notifications.push.groupMessage',
          { locale: user.locale },
        ),
      ),
      unread: await this.unread(user),
      bannedName: this.bannedName(user),
    });
  }

  /** How a banned person is named to `user`, as the app names them. */
  private bannedName(user: User): string {
    return String(
      this.i18n.translate('notifications.push.bannedName', {
        locale: user.locale,
      }),
    );
  }

  /** For the app's badge: unread notifications and unread messages together. */
  private async unread(user: User): Promise<number> {
    const [{ count }, { messages }] = await Promise.all([
      this.notifications.unreadCount(user),
      this.conversations.unread(user.actorId),
    ]);
    return count + messages;
  }
}
