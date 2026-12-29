import { Injectable } from '@nestjs/common';
import type { InboxContext } from '@fedify/fedify';
import { ChatMessage, type Update } from '@fedify/vocab';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import type { GroupChatNotice } from '../group-chats/group-chat.events.js';
import {
  type GroupNoticeContent,
  readGroupNotice,
} from '../group-chats/group-chat-notice.js';
import { BetweenServers } from './between-servers.js';
import { FederatedActors } from './federated-actors.service.js';
import { InboxHandlers, objectOf } from './inbox.handlers.js';
import { Budget } from './relay-budget.js';
import { RemoteGroupChats } from './remote-group-chats.js';

/** The time a notice may take to learn who wrote, someone of a third server. */
const SENDER_MS = 3_000;

/** One of the people a notice is about, who is of this server. */
interface Told {
  actorId: string;
  now: GroupNoticeContent['people'][number]['now'];
}

/**
 * What another Pletyvo server tells of a group chat there that people here
 * are in or invited to (GroupChatNotices there): an `Update`, by the
 * chat's owner, of a `ChatMessage` with ids and where each of those people
 * stands. Taken only from the owner; what was written is not in it.
 */
@Injectable()
export class RemoteGroupChatNotices {
  constructor(
    private readonly inbox: InboxHandlers,
    private readonly actors: ActorsService,
    private readonly federated: FederatedActors,
    private readonly between: BetweenServers,
    private readonly chats: RemoteGroupChats,
  ) {}

  /**
   * Whether the activity was such a notice, taken or ignored on purpose.
   * One whose invitation can't be read from there yet throws, and is tried
   * again later.
   */
  async told(ctx: InboxContext<void>, update: Update): Promise<boolean> {
    const by = update.actorId;
    // Not theirs to say, whatever it is: said by what handles posts.
    if (!by || update.objectId?.origin !== by.origin) return false;
    // Of their own profile: read by what drops its cached copy first
    // (RemoteActorUpdates), as an activity keeps the object it was read with.
    if (update.objectId.href === by.href) return false;
    const object = await objectOf(ctx, update);
    const notice = readGroupNotice(object);
    if (notice === null) return false;
    const ignore = (reason: string): true => {
      this.inbox.ignore(update, reason);
      return true;
    };
    if (
      !notice ||
      !(object instanceof ChatMessage) ||
      object.id?.origin !== by.origin ||
      object.attributionIds.length !== 1 ||
      object.attributionIds[0].href !== by.href
    )
      return ignore('it is no notice of a group chat');
    const people = await this.peopleHere(ctx, notice);
    if (people.length === 0) return ignore('it is about nobody here');
    const owner = await this.owner(ctx, update, notice, people);
    if (!owner) return ignore('it is of no group chat of someone here');
    await this.take(owner, notice, people);
    return true;
  }

  private async take(
    owner: Actor,
    notice: GroupNoticeContent,
    people: Told[],
  ): Promise<void> {
    const { chatId, groupId, at } = notice;
    const others: string[] = [];
    for (const { actorId, now } of people) {
      const hidden = await this.chats.hides(owner, actorId, chatId);
      const taken = now
        ? await this.chats.take(
            owner,
            actorId,
            { chatId, groupId, at, now },
            { anew: notice.what === 'invited' && now.state === 'invited' },
          )
        : await this.chats.drop(owner, actorId, chatId, at);
      // Told at once: what comes next may fail, and is no news to them when
      // all of it is taken again.
      if (taken.invited)
        this.chats.tell({
          chatId,
          actorIds: [actorId],
          what: 'invited',
          senderActorId: owner.id,
          push: now?.muted ? [] : [{ actorId, preferenceId: taken.invited }],
        });
      // Late or not, what it names is news to the open tabs of who is in.
      else if (
        !hidden &&
        (taken.changed || (await this.chats.row(actorId, chatId)))
      )
        others.push(actorId);
    }
    if (others.length > 0)
      this.chats.tell(await this.newsFor(others, notice, owner));
  }

  /** What the open tabs hear, and who is pushed to. */
  private async newsFor(
    actorIds: string[],
    { chatId, what, messageId, keyId, sender }: GroupNoticeContent,
    owner: Actor,
  ): Promise<GroupChatNotice> {
    const about = { chatId, actorIds };
    if (what === 'message' && messageId) {
      const from =
        sender === undefined
          ? null
          : sender === owner.uri
            ? owner
            : await this.between.actorAt(sender, new Budget(SENDER_MS));
      return {
        ...about,
        what,
        messageId,
        senderActorId: from?.id ?? null,
        push: (await this.targets(actorIds, chatId)).filter(
          (one) => one.actorId !== from?.id,
        ),
      };
    }
    if ((what === 'deleted' || what === 'reacted') && messageId)
      return { ...about, what, messageId };
    if (what === 'key' && keyId) return { ...about, what, keyId };
    return { ...about, what: 'changed' };
  }

  private async targets(actorIds: string[], chatId: string) {
    const rows = await Promise.all(
      actorIds.map((actorId) => this.chats.row(actorId, chatId)),
    );
    return rows.flatMap((row) =>
      row && !row.standing.muted
        ? { actorId: row.actorId, preferenceId: row.preferenceId }
        : [],
    );
  }

  private async peopleHere(
    ctx: InboxContext<void>,
    { people }: GroupNoticeContent,
  ): Promise<Told[]> {
    const here: Told[] = [];
    for (const { member, now } of people) {
      const parsed = ctx.parseUri(new URL(member));
      if (parsed?.type !== 'actor') continue;
      // Hidden from other servers or not: they may be in the chat already.
      const local = await this.federated.find(parsed.identifier, {
        withHidden: true,
      });
      if (local?.actor.type === 'person')
        here.push({ actorId: local.actor.id, now });
    }
    return here;
  }

  /**
   * Who sent it, if a group chat of theirs is what it can be about: known
   * already, or read from their server for an invitation.
   */
  private async owner(
    ctx: InboxContext<void>,
    update: Update,
    { chatId, what }: GroupNoticeContent,
    people: Told[],
  ): Promise<Actor | null> {
    const known = await this.actors.findRemote(update.actorId!.href);
    if (what !== 'invited') {
      if (!known) return null;
      const rows = await Promise.all(
        people.map(({ actorId }) => this.chats.row(actorId, chatId)),
      );
      return rows.some((row) => row?.ownerId === known.id) ? known : null;
    }
    const sender = await this.inbox.sender(update, ctx.documentLoader);
    return sender?.input.type === 'person'
      ? this.actors.upsertRemote(sender.input)
      : null;
  }
}
