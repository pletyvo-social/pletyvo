import { Injectable, Logger } from '@nestjs/common';
import { OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  type Activity,
  Announce,
  Create,
  Delete,
  EmojiReact,
  Join,
  Like,
  Undo,
} from '@fedify/vocab';
import { DataSource, IsNull } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { GroupMember } from '../groups/group-member.entity.js';
import type { GroupNotice } from '../groups/group-notice.js';
import { PostLike } from '../posts/post-like.entity.js';
import { PostReaction } from '../posts/post-reaction.entity.js';
import { Post } from '../posts/post.entity.js';
import { FederatedActors } from './federated-actors.service.js';
import { FederatedPosts } from './federated-posts.service.js';
import { consumer, NOTICE_TOPICS } from './federation-outbox.js';
import { FederationService } from './federation.service.js';
import { recipientOf } from './friend-activities.js';
import { GroupPeers } from './group-peers.js';
import { FederationHandOffs, type HandOff } from './hand-offs.js';
import { secureRecipients } from './secure-recipients.js';
import { toInstant } from './temporal.js';

/** From this `groupMembers` in NodeInfo on, a server takes a group's notices. */
const NOTICES_LEVEL = 2;

/** What a notice is about, as it stands now. */
interface About {
  notice: GroupNotice;
  group: URL;
  actor: URL;
  subject: Post | null;
}

/**
 * Tells the server of a group's member, on another Pletyvo server, what a
 * member here would be notified of: a comment on their post, an answer to
 * their comment, a like, a reaction, a share, someone asking to join a
 * group they moderate. NotificationListeners says whom it is for (so it
 * works for what they wrote as a persona or as the group) and records it
 * in the outbox; their server notifies them, as they chose there.
 *
 * It is an `Announce` by the group, to that person alone, of what
 * happened (`to` names them, `target` what of theirs it is about), since
 * their server may never hear of it from who did it, someone on a third
 * server. The activity inside is named under the group's own address, so
 * it is taken on the group's word and never fetched. What is over is
 * announced as its `Undo`, or the `Delete` of a comment. Each says when it
 * was said (`published`): of two about the same thing the later one
 * holds, in whichever order they are read there.
 *
 * What is sent is what stands when its turn comes, one at a time for a
 * person and a thing (the outbox's key): nothing for a like taken back
 * since. Nothing of someone who hides their profile from other servers.
 */
@Injectable()
export class GroupNotices {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federation: FederationService,
    private readonly federated: FederatedActors,
    private readonly posts: FederatedPosts,
    private readonly peers: GroupPeers,
    private readonly handOffs: FederationHandOffs,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  /**
   * Whether `author`, on another server, hears of likes and reactions to
   * `post` by the group's notices: it is on a group's wall here, they are
   * a member, and their server takes them. Then nothing goes from who
   * liked it.
   */
  async tell(post: Post, author: Actor): Promise<boolean> {
    if (author.domain === null) return false;
    const [group, member] = await Promise.all([
      this.db.manager.existsBy(Actor, {
        id: post.wallActorId,
        type: 'group',
        domain: IsNull(),
      }),
      this.isMember(post.wallActorId, author.id),
    ]);
    return (
      group &&
      member &&
      (await this.peers.level(author.domain)) >= NOTICES_LEVEL
    );
  }

  @OnOutboxMessage(NOTICE_TOPICS.told, consumer('GroupNotices'))
  told(notice: GroupNotice, context: OutboxHandlerContext): Promise<void> {
    return this.send(notice, context, false);
  }

  @OnOutboxMessage(NOTICE_TOPICS.over, consumer('GroupNotices'))
  over(notice: GroupNotice, context: OutboxHandlerContext): Promise<void> {
    return this.send(notice, context, true);
  }

  private send(
    notice: GroupNotice,
    context: OutboxHandlerContext,
    over: boolean,
  ): Promise<void> {
    return this.handOffs.run(
      context,
      this.logger,
      'Telling a member’s server what happened in a group failed',
      (handOff) => this.sendNow(handOff, context.message.id, notice, over),
    );
  }

  private async sendNow(
    handOff: HandOff,
    messageId: string,
    notice: GroupNotice,
    over: boolean,
  ): Promise<void> {
    const { manager } = this.db;
    const [group, member] = await Promise.all([
      this.federated.findById(notice.groupId),
      manager.findOneBy(Actor, { id: notice.recipientActorId }),
    ]);
    if (group?.actor.type !== 'group' || !member?.domain) return;
    if (!(await this.isMember(notice.groupId, member.id))) return;
    // Silent: asked again when the message is tried again.
    if ((await this.peers.status(member.domain)) === 'unknown')
      throw new Error('The member’s server is silent');
    if ((await this.peers.level(member.domain)) < NOTICES_LEVEL) return;
    const actor = await this.uriOf(handOff, notice, over);
    const commentOver =
      over && (notice.type === 'comment' || notice.type === 'reply');
    const subject =
      notice.subjectId &&
      (await manager.findOneBy(Post, {
        id: notice.subjectId,
        ...(!commentOver && { deletedAt: IsNull() }),
      }));
    // Gone with its subject: their server hears of that deletion. But a
    // deleted comment's answers stay, each until its own.
    if (!actor || (notice.subjectId && !subject)) return;
    const groupUri = handOff.ctx.getActorUri(group.identifier);
    const about: About = {
      notice,
      group: groupUri,
      actor,
      subject: subject || null,
    };
    const said = new Date();
    const object = over
      ? await this.ending(about, messageId)
      : await this.happened(about, handOff);
    if (!object) return;
    const [to] = secureRecipients(
      [recipientOf(member)],
      this.federation.allowInsecure,
      this.logger,
    );
    if (!to) return;
    await handOff.send(
      { identifier: group.identifier },
      to,
      new Announce({
        id: new URL(`${groupUri.href}#notices/${messageId}`),
        actor: groupUri,
        to: new URL(member.uri),
        object,
        target: subject ? new URL(subject.uri) : groupUri,
        published: toInstant(said),
      }),
      {
        // For them alone.
        preferSharedInbox: false,
        orderingKey: `notice:${groupUri.href} ${member.uri}`,
      },
    );
  }

  private isMember(groupActorId: string, memberActorId: string) {
    return this.db.manager.existsBy(GroupMember, {
      groupActorId,
      memberActorId,
      status: 'active',
    });
  }

  /** Who did it, by their address; null for someone other servers may not see, unless it is over. */
  private async uriOf(
    handOff: HandOff,
    { actorId, recipientActorId }: GroupNotice,
    over: boolean,
  ): Promise<URL | null> {
    const actor = await this.db.manager.findOneBy(Actor, { id: actorId });
    if (!actor) return null;
    if (actor.domain !== null) return new URL(actor.uri);
    const shown = await this.federated.findById(
      actorId,
      over ? { withHidden: true } : { friends: [recipientActorId] },
    );
    return shown && handOff.ctx.getActorUri(shown.identifier);
  }

  /** The activity that says it happened, while it stands; null once it is over. */
  private async happened(
    about: About,
    handOff: HandOff,
  ): Promise<Activity | null> {
    const { notice, actor, subject, group } = about;
    const { manager } = this.db;
    const { sourceId } = notice;
    switch (notice.type) {
      case 'like': {
        const liked = await manager.existsBy(PostLike, {
          postId: subject!.id,
          actorId: notice.actorId,
        });
        return liked ? activityOf(about) : null;
      }
      case 'reaction': {
        const given = await manager.findOneBy(PostReaction, {
          postId: subject!.id,
          actorId: notice.actorId,
        });
        return given && activityOf(about, given.emoji);
      }
      case 'repost': {
        const shared = await manager.existsBy(Post, {
          id: sourceId!,
          deletedAt: IsNull(),
        });
        return shared ? activityOf(about) : null;
      }
      case 'group_join_request': {
        const asked = await manager.existsBy(GroupMember, {
          id: sourceId!,
          status: 'pending',
        });
        return asked ? activityOf(about) : null;
      }
      default: {
        const comment = await manager.findOneBy(Post, {
          id: sourceId!,
          deletedAt: IsNull(),
        });
        if (!comment) return null;
        const [note] = await this.posts.notes(handOff.ctx, [comment], {
          signal: handOff.signal,
          hidden: new Set(),
          addressed: false,
        });
        return new Create({
          id: new URL(`${group.href}#comments/${comment.id}`),
          actor,
          object: note,
        });
      }
    }
  }

  /** The activity that says it is over; null while it stands. */
  private async ending(
    about: About,
    messageId: string,
  ): Promise<Activity | null> {
    const { notice, actor, subject, group } = about;
    const { manager } = this.db;
    const id = new URL(`${group.href}#undos/${messageId}`);
    if (notice.type === 'comment' || notice.type === 'reply') {
      const comment = await manager.findOneBy(Post, { id: notice.sourceId! });
      return comment?.deletedAt
        ? new Delete({ id, actor, object: new URL(comment.uri) })
        : null;
    }
    const of = { postId: subject?.id, actorId: notice.actorId };
    const stands =
      notice.type === 'like'
        ? await manager.existsBy(PostLike, of)
        : notice.type === 'reaction'
          ? await manager.existsBy(PostReaction, of)
          : notice.type === 'repost'
            ? await manager.existsBy(Post, {
                id: notice.sourceId!,
                deletedAt: IsNull(),
              })
            : await manager.existsBy(GroupMember, {
                id: notice.sourceId!,
                status: 'pending',
              });
    return stands ? null : new Undo({ id, actor, object: activityOf(about) });
  }
}

/** What was done, but for a comment: the same id each time, so its Undo names it. */
function activityOf(
  { notice, group, actor, subject }: About,
  emoji?: string,
): Like | EmojiReact | Announce | Join {
  const id = (kind: string, of: string | null) =>
    new URL(`${group.href}#${kind}/${of}`);
  switch (notice.type) {
    case 'reaction':
      return new EmojiReact({
        id: id('reactions', `${notice.actorId}/${notice.subjectId}`),
        actor,
        object: new URL(subject!.uri),
        ...(emoji && { content: emoji }),
      });
    case 'repost':
      return new Announce({
        id: id('shares', notice.sourceId),
        actor,
        object: new URL(subject!.uri),
      });
    case 'group_join_request':
      return new Join({
        id: id('requests', notice.sourceId),
        actor,
        object: group,
      });
    default:
      return new Like({
        id: id('likes', `${notice.actorId}/${notice.subjectId}`),
        actor,
        object: new URL(subject!.uri),
      });
  }
}
