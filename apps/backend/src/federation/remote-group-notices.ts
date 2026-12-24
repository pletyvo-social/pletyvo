import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import type { InboxContext } from '@fedify/fedify';
import {
  type Activity,
  Announce,
  Create,
  Delete,
  EmojiReact,
  Join,
  Like,
  Note,
  Undo,
} from '@fedify/vocab';
import { DataSource, IsNull, MoreThanOrEqual } from 'typeorm';
import { setTimeout as wait } from 'node:timers/promises';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { reactionEmojiSchema } from '../common/emoji.js';
import { GroupMember } from '../groups/group-member.entity.js';
import {
  NOTICE_EVENTS,
  type NoticeOver,
  type NoticeTold,
  type NoticeType,
} from '../groups/group-notice.js';
import { deletePost } from '../posts/delete-post.js';
import { POST_EVENTS, type PostEvent } from '../posts/post.events.js';
import { PostReaction } from '../posts/post-reaction.entity.js';
import { Post } from '../posts/post.entity.js';
import { BetweenServers } from './between-servers.js';
import { FederatedActors } from './federated-actors.service.js';
import { InboxHandlers } from './inbox.handlers.js';
import { Budget, LATER } from './relay-budget.js';
import { readRemoteNote } from './remote-note.js';
import { RemotePosts } from './remote-posts.js';
import { ofServer } from './remote-wall-posts.js';
import { toDate } from './temporal.js';
import { UndoneLike } from './undone-like.entity.js';

/** What someone here did there is kept once that server's answer is in: looked for this often, and this long. */
const OWN_TRIES = 6;
const OWN_EVERY_MS = 500;

/** A notice, once it is known to be the group's, for a member here. */
interface Notice {
  announce: Announce;
  group: Actor;
  recipient: Actor;
  said: Date;
}

/** What a notice (or the Undo in one) says was done: to `post`, or to `comment` under it. */
interface Done {
  type: Exclude<NoticeType, 'comment' | 'reply'>;
  /** Its id, the same in the notice that ends it. */
  id: string;
  actorUri: string;
  post: Post | null;
  comment: Post | null;
  emoji: string | null;
}

/**
 * What a group on another Pletyvo server tells this one for a member here
 * to be notified of (GroupNotices there): an `Announce` by the group, for
 * that person. Taken only from the group whose wall it is on, about
 * something on that group's server, for a person here who is an active
 * member. Who did it is taken on its word, someone of a third server or of
 * this one included: a false one is a wrong line in a list. Words,
 * reactions and shares by someone here never are: they must be theirs here.
 *
 * A notice that ends something is remembered for a day (UndoneLike, with
 * when it was said), so one said before it but read after it tells
 * nothing.
 */
@Injectable()
export class RemoteGroupNotices {
  constructor(
    private readonly inbox: InboxHandlers,
    private readonly federated: FederatedActors,
    private readonly actors: ActorsService,
    private readonly servers: BetweenServers,
    private readonly remotePosts: RemotePosts,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  async announced(ctx: InboxContext<void>, announce: Announce): Promise<void> {
    const notice = await this.noticeOf(ctx, announce);
    if (!notice) return this.inbox.ignore(announce, 'it is no group’s notice');
    // Embedded, under the group's own address; anything else isn't its word.
    const object = await embedded(announce, notice.group);
    if (object instanceof Create) return this.commented(notice, object);
    if (object instanceof Delete) return this.commentDeleted(notice, object);
    if (object instanceof Undo) {
      const undone = await embedded(object, notice.group);
      const done = undone && (await this.doneIn(notice, undone));
      if (!done) return this.inbox.ignore(announce, 'it ends nothing here');
      return this.ended(notice, done);
    }
    const done = object && (await this.doneIn(notice, object));
    if (!done) return this.inbox.ignore(announce, 'it is about nothing here');
    return this.happened(notice, done);
  }

  /** The notice, if it is by a group on another server, for an active member of it here. */
  private async noticeOf(
    ctx: InboxContext<void>,
    announce: Announce,
  ): Promise<Notice | null> {
    const group =
      announce.actorId && (await this.actors.findRemote(announce.actorId.href));
    const to = announce.toId && ctx.parseUri(announce.toId);
    if (group?.type !== 'group' || to?.type !== 'actor' || !announce.published)
      return null;
    const person = await this.federated.find(to.identifier, {
      withHidden: true,
    });
    const member =
      person?.actor.type === 'person' &&
      (await this.db.manager.existsBy(GroupMember, {
        groupActorId: group.id,
        memberActorId: person.actor.id,
        status: 'active',
      }));
    return member
      ? {
          announce,
          group,
          recipient: person.actor,
          said: toDate(announce.published),
        }
      : null;
  }

  private async happened(notice: Notice, done: Done): Promise<void> {
    const actor = await this.actorOf(done.actorUri);
    if (!actor)
      return this.inbox.ignore(notice.announce, 'who did it is unknown');
    if (!(await this.standsHere(done, actor)))
      return this.inbox.ignore(notice.announce, 'nobody here did it');
    if (done.type === 'reaction' && actor.domain !== null) {
      if (!done.emoji)
        return this.inbox.ignore(notice.announce, 'its content is no emoji');
      // What the notification shows; the group's server counts them.
      await this.db.manager.query(
        `INSERT INTO post_reactions (post_id, actor_id, emoji, uri, created_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (post_id, actor_id) DO UPDATE SET
           emoji = EXCLUDED.emoji, uri = EXCLUDED.uri, created_at = EXCLUDED.created_at
         WHERE post_reactions.created_at < EXCLUDED.created_at`,
        [done.comment!.id, actor.id, done.emoji, done.id, notice.said],
      );
    }
    this.tell(notice, done.id, {
      type: done.type,
      actorId: actor.id,
      postId: done.post?.id ?? null,
      commentId: done.comment?.id ?? null,
      groupId: done.post ? null : notice.group.id,
      sourceKey: await this.toldKeyOf(done, actor),
    });
  }

  /**
   * Whether what someone here is said to have done is theirs here: their
   * reaction or share, waited for a moment, as the notice may come before
   * the answer to it. True for anyone else, and for the rest.
   */
  private async standsHere(done: Done, actor: Actor): Promise<boolean> {
    if (actor.domain !== null) return true;
    if (done.type === 'reaction')
      return !!(await soon(() =>
        this.db.manager.findOneBy(PostReaction, {
          postId: done.comment!.id,
          actorId: actor.id,
        }),
      ));
    if (done.type === 'repost')
      return !!(await soon(() => this.shareHere(done, actor)));
    return true;
  }

  /** The share, when it is stored here too. */
  private shareHere(done: Done, actor: Actor): Promise<Post | null> {
    return this.db.manager.findOne(Post, {
      where: {
        authorActorId: actor.id,
        sharedPostId: done.post!.id,
        deletedAt: IsNull(),
      },
      order: { id: 'DESC' },
    });
  }

  /** `sourceKeyOf()`; for a share stored here too, as NotificationListeners tells of it. */
  private async toldKeyOf(done: Done, actor: Actor): Promise<string> {
    const share =
      done.type === 'repost' ? await this.shareHere(done, actor) : null;
    return share ? `repost:${share.id}` : sourceKeyOf(done, actor);
  }

  private async ended(notice: Notice, done: Done): Promise<void> {
    await this.remember(notice, done.id);
    // Someone never heard of did nothing told here.
    const actor = await this.db.manager.findOneBy(Actor, {
      uri: done.actorUri,
    });
    if (!actor) return;
    // Those of people here end here.
    if (done.type === 'reaction' && actor.domain !== null)
      await this.db.manager.query(
        `DELETE FROM post_reactions
         WHERE post_id = $1 AND actor_id = $2 AND created_at <= $3`,
        [done.comment!.id, actor.id, notice.said],
      );
    this.events.emit(NOTICE_EVENTS.over, {
      sourceKey: sourceKeyOf(done, actor),
    } satisfies NoticeOver);
  }

  /** A comment on the member's post, or an answer to their comment (`target` says which): kept, and told. */
  private async commented(notice: Notice, create: Create): Promise<void> {
    const { announce, group } = notice;
    const object = await create.getObject({ suppressError: true });
    const note =
      object instanceof Note ? await readRemoteNote(object, 'comment') : null;
    if (
      !note ||
      !ofServer(group, note.uri) ||
      note.authorUri !== create.actorId?.href
    )
      return this.inbox.ignore(announce, 'it says nothing readable');
    const subject = await this.onWall(group, announce.targetId);
    const post = subject?.replyToPostId
      ? await this.db.manager.findOneBy(Post, {
          id: subject.replyToPostId,
          deletedAt: IsNull(),
        })
      : subject;
    if (!subject || !post)
      return this.inbox.ignore(announce, 'it is about nothing here');
    const author = await this.actorOf(note.authorUri);
    if (!author) return this.inbox.ignore(announce, 'its author is unknown');
    // Deleted there since, by a notice read before this one.
    if (await this.overSince(notice, note.uri))
      return this.inbox.ignore(announce, 'its comment is deleted since');
    const comment =
      author.domain === null
        ? await this.sentFromHere(note.uri)
        : await this.remotePosts.keepComment(post, author, note);
    if (
      !comment ||
      comment.deletedAt ||
      comment.replyToPostId !== post.id ||
      comment.authorActorId !== author.id
    )
      return this.inbox.ignore(announce, 'its comment is not kept here');
    // Deleted while it was being kept: that found no comment to delete.
    if (author.domain !== null && (await this.overSince(notice, note.uri))) {
      await this.db.transaction((manager) => deletePost(manager, comment));
      return this.inbox.ignore(announce, 'its comment is deleted since');
    }
    const type = subject.replyToPostId ? 'reply' : 'comment';
    this.tell(notice, note.uri, {
      type,
      actorId: author.id,
      postId: post.id,
      commentId: comment.id,
      groupId: null,
      sourceKey: `${type}:${comment.id}`,
    });
  }

  private async commentDeleted(notice: Notice, gone: Delete): Promise<void> {
    const uri = gone.objectId;
    if (!uri || !ofServer(notice.group, uri.href))
      return this.inbox.ignore(notice.announce, 'it ends nothing here');
    await this.remember(notice, uri.href);
    const comment = await this.onWall(notice.group, uri);
    if (!comment?.replyToPostId) return;
    await this.db.transaction((manager) => deletePost(manager, comment));
    this.events.emit(POST_EVENTS.commentDeleted, {
      postId: comment.id,
    } satisfies PostEvent);
  }

  private tell(
    { group, recipient, said }: Notice,
    activityUri: string,
    told: Omit<
      NoticeTold,
      'recipientActorId' | 'activityUri' | 'groupUri' | 'said'
    >,
  ): void {
    this.activity.record('federation.group_notice', {
      actorId: told.actorId,
      groupId: group.id,
    });
    this.events.emit(NOTICE_EVENTS.told, {
      ...told,
      recipientActorId: recipient.id,
      activityUri,
      groupUri: group.uri,
      said,
    } satisfies NoticeTold);
  }

  /** Whether the group said `uri` was over, when it said this or later. */
  private overSince({ group, said }: Notice, uri: string): Promise<boolean> {
    return this.db.manager.existsBy(UndoneLike, {
      uri,
      actorUri: group.uri,
      createdAt: MoreThanOrEqual(said),
    });
  }

  /** Notes that `uri` was over when the notice said so; a day ahead at most, so it is forgotten in time. */
  private async remember({ group, said }: Notice, uri: string): Promise<void> {
    await this.db.manager.query(
      `INSERT INTO undone_likes (uri, actor_uri, created_at)
       VALUES ($1, $2, LEAST($3::timestamptz, now() + interval '1 day'))
       ON CONFLICT (uri, actor_uri) DO UPDATE
       SET created_at = GREATEST(undone_likes.created_at, EXCLUDED.created_at)`,
      [uri, group.uri, said],
    );
  }

  private async doneIn(
    { group, announce }: Notice,
    activity: Activity,
  ): Promise<Done | null> {
    const type =
      activity instanceof Like
        ? 'like'
        : activity instanceof EmojiReact
          ? 'reaction'
          : activity instanceof Announce
            ? 'repost'
            : activity instanceof Join
              ? 'group_join_request'
              : null;
    if (!type || !activity.id || !activity.actorId) return null;
    const done = {
      type,
      id: activity.id.href,
      actorUri: activity.actorId.href,
      emoji:
        reactionEmojiSchema.safeParse(activity.content?.toString()).data ??
        null,
    } as const;
    if (type === 'group_join_request')
      return activity.objectId?.href === group.uri
        ? { ...done, post: null, comment: null }
        : null;
    if (activity.objectId?.href !== announce.targetId?.href) return null;
    const subject = await this.onWall(group, activity.objectId);
    if (!subject) return null;
    if (!subject.replyToPostId)
      return type === 'reaction'
        ? null
        : { ...done, post: subject, comment: null };
    const post = await this.db.manager.findOneBy(Post, {
      id: subject.replyToPostId,
      deletedAt: IsNull(),
    });
    return post && type !== 'repost'
      ? { ...done, post, comment: subject }
      : null;
  }

  /** The live post or comment `uri` names, on the group's wall and of its server. */
  private async onWall(group: Actor, uri: URL | null): Promise<Post | null> {
    if (!uri || !ofServer(group, uri.href)) return null;
    return this.db.manager.findOneBy(Post, {
      uri: uri.href,
      wallActorId: group.id,
      deletedAt: IsNull(),
    });
  }

  /** Who did it; when their server is silent, asked again later (it throws). */
  private async actorOf(uri: string): Promise<Actor | null> {
    const actor = await this.servers.actorOrLater(uri, new Budget());
    if (actor === LATER) throw new Error('The server of who did it is silent');
    return actor;
  }

  /**
   * A comment someone here wrote there, by its id there. The notice may
   * come before the answer that brings the comment: waited for a moment.
   */
  private sentFromHere(uri: string): Promise<Post | null> {
    return soon(() => this.db.manager.findOneBy(Post, { uri }));
  }
}

/** What `find` finds, asked a few times when it is nothing yet. */
async function soon<T>(find: () => Promise<T | null>): Promise<T | null> {
  for (let tries = 1; ; tries += 1) {
    const found = await find();
    if (found || tries === OWN_TRIES) return found;
    await wait(OWN_EVERY_MS);
  }
}

/** The activity inside, if it is there whole and named under the group's own server; never fetched. */
async function embedded(
  activity: Announce | Undo,
  group: Actor,
): Promise<Activity | null> {
  const { objectId } = activity;
  if (!objectId || !ofServer(group, objectId.href)) return null;
  const object = await activity.getObject({
    // Named by its id only: not looked for.
    documentLoader: () => Promise.reject(new Error('Not embedded')),
    suppressError: true,
  });
  return object as Activity | null;
}

/** As NotificationListeners names what people here do, so a thing told both ways is one line. */
function sourceKeyOf({ type, id, post, comment }: Done, actor: Actor): string {
  if (type === 'repost' || type === 'group_join_request')
    return `${type}:${id}`;
  return `${type}:${actor.id}:${(comment ?? post)!.id}`;
}
