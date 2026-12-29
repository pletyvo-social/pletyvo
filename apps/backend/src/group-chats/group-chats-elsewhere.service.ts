import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { z } from 'zod';
import type { Actor } from '../actors/actor.entity.js';
import { type ActivityEvent, ActivityLog } from '../common/activity-log.js';
import type { Viewer } from '../common/viewer.js';
import { Block } from '../conversations/block.entity.js';
import { E2eeAccounts } from '../e2ee/e2ee-accounts.service.js';
import type { KeyRecordView } from '../e2ee/e2ee.views.js';
import { BetweenServers, Unreachable } from '../federation/between-servers.js';
import {
  type AskOptions,
  isUnavailable,
  RemoteGroupChats,
  standingOf,
  type Taken,
} from '../federation/remote-group-chats.js';
import { Budget, inTurns } from '../federation/relay-budget.js';
import { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { FollowsService } from '../follows/follows.service.js';
import type {
  MarkReadInput,
  MessagePageQuery,
} from '../messages/message.schemas.js';
import type { ActorSummary } from '../profiles/profile.views.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import {
  chatServerSilent,
  groupForbidden,
  groupStale,
  groupUnavailable,
} from './group-chat.errors.js';
import {
  groupStandingAnswerSchema,
  type GroupStanding,
} from './group-chat-notice.js';
import type {
  GroupDeparture,
  GroupKeyInput,
  GroupNotificationsInput,
  GroupRecordsInput,
  GroupTrustInput,
  PutGroupProfileInput,
  ReactInGroupInput,
  SendGroupMessageInput,
} from './group-chat.schemas.js';
import type {
  GroupChatDetails,
  GroupChatView,
  GroupKeyList,
  GroupMessagePage,
  GroupMessageView,
  GroupProfileView,
  GroupReactionList,
  GroupRecordList,
} from './group-chat.views.js';
import {
  type ChatWire,
  detailsWireSchema,
  joinWireSchema,
  keysWireSchema,
  messageWireSchema,
  pageWireSchema,
  type PersonWire,
  profileWireSchema,
  reactionsWireSchema,
  type RecordWire,
  recordsWireSchema,
} from './group-chat-wire.js';
import { GroupDepartures } from './group-departures.js';
import { RemoteGroupChat } from './remote-group-chat.entity.js';

/** How long the people an answer names may take to be read, those not known here. */
const PEOPLE_MS = 3_000;
/** People read at once. */
const AT_ONCE = 8;
/** A page of messages: 50 of the longest, with their reactions. */
const PAGE = { maxBytes: 24 * 1024 * 1024, timeoutMs: 20_000 };
/** Chat keys, or key records, of a group of 100. */
const KEYS = { maxBytes: 12 * 1024 * 1024, timeoutMs: 15_000 };

/** Someone's chat on another server, with its owner. */
export type Elsewhere = RemoteGroupChat & { owner: Actor };

const text = (bytes: Buffer) => bytes.toString('base64url');

/**
 * Group chats of other Pletyvo servers for people of this one, as
 * GroupChatsService and its neighbours are for those here: each request is
 * asked of the chat's server, signed by the person. What it answers is
 * theirs to say, but for who people are, which this server knows, and
 * the person's own marks, which only it has.
 */
@Injectable()
export class GroupChatsElsewhere {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly remote: RemoteGroupChats,
    private readonly between: BetweenServers,
    private readonly blocks: FederationBlocks,
    private readonly departures: GroupDepartures,
    private readonly accounts: E2eeAccounts,
    private readonly profiles: ProfilesService,
    private readonly follows: FollowsService,
    private readonly activity: ActivityLog,
  ) {}

  /** The chat, if it is one of another server; a blocked one's are not there. */
  async find(user: Viewer, chatId: string): Promise<Elsewhere | null> {
    const row = await this.db.getRepository(RemoteGroupChat).findOne({
      where: { actorId: user.actorId, chatId },
      relations: { owner: true },
    });
    if (!row) return null;
    if (await this.blocks.isBlockedUrl(row.owner!.uri))
      throw groupUnavailable();
    return row as Elsewhere;
  }

  /**
   * As their servers last said, without waiting for any; those are asked
   * again behind it, and the app hears of what changed.
   */
  async list(user: Viewer): Promise<GroupChatView[]> {
    const rows = await this.db.getRepository(RemoteGroupChat).find({
      where: { actorId: user.actorId },
      relations: { owner: true },
    });
    if (rows.length === 0) return [];
    void this.remote.refresh(user.actorId);
    const shown = await Promise.all(
      rows.map(async (row) =>
        (await this.blocks.isBlockedUrl(row.owner!.uri)) ||
        (row.standing.state === 'invited' &&
          (await this.blocked(user.actorId, row.ownerId)))
          ? []
          : [row],
      ),
    );
    return this.views(user, shown.flat());
  }

  async details(user: Viewer, chat: Elsewhere): Promise<GroupChatDetails> {
    const {
      at,
      chat: now,
      members,
    } = await this.relay(user, chat, 'GET', '', detailsWireSchema, KEYS);
    await this.keep(user, chat, at, now);
    const people = await this.people(members.map((one) => one.actor));
    return {
      chat: await this.view(user, chat.chatId),
      members: members.map(({ actor, ...member }) => ({
        ...member,
        actor: people.get(actor.url)!,
      })),
    };
  }

  async join(user: Viewer, chat: Elsewhere): Promise<GroupChatView> {
    if (
      chat.standing.state === 'invited' &&
      (await this.blocked(user.actorId, chat.ownerId))
    )
      throw groupUnavailable();
    const { at, chat: now } = await this.relay(
      user,
      chat,
      'POST',
      '/join',
      joinWireSchema,
    );
    const { changed } = await this.keep(user, chat, at, now);
    if (changed) this.told(user, chat, 'group_chat.joined');
    return this.view(user, chat.chatId);
  }

  /** At once, whether that server answers or not: it is told later then. */
  async depart(
    user: Viewer,
    chat: Elsewhere,
    { memberId, proof }: GroupDeparture,
  ): Promise<void> {
    // The owner is on that server: nobody here removes anyone else.
    if (memberId !== user.actorId) throw groupForbidden();
    // Declining what they have joined since, on another device. That server
    // would say the same, but may be silent.
    if (!proof && chat.standing.state === 'member') throw groupStale();
    await this.departures.leave(chat, proof);
    this.told(
      user,
      chat,
      chat.standing.state === 'invited'
        ? 'group_chat.invitation_declined'
        : 'group_chat.left',
    );
  }

  async notifications(
    user: Viewer,
    chat: Elsewhere,
    input: GroupNotificationsInput,
  ): Promise<void> {
    await this.stand(user, chat, 'PUT', '/notifications', input);
    this.told(
      user,
      chat,
      input.muted ? 'group_chat.muted' : 'group_chat.unmuted',
    );
  }

  async markRead(
    user: Viewer,
    chat: Elsewhere,
    input: MarkReadInput,
  ): Promise<void> {
    await this.stand(user, chat, 'POST', '/read', input);
    this.remote.tell({
      chatId: chat.chatId,
      actorIds: [user.actorId],
      what: 'read',
      upTo: input.upTo,
    });
  }

  keys(user: Viewer, chat: Elsewhere, ids?: string[]): Promise<GroupKeyList> {
    const query = ids ? `?ids=${ids.join(',')}` : '';
    return this.relay(user, chat, 'GET', `/keys${query}`, keysWireSchema, KEYS);
  }

  async addKey(
    user: Viewer,
    chat: Elsewhere,
    body: GroupKeyInput,
  ): Promise<void> {
    await this.relay(user, chat, 'POST', '/keys', null, { ...KEYS, body });
    this.record(user, chat, 'group_chat.key_added');
  }

  /** The name and picture; the ones last read while they are the latest. */
  async profile(user: Viewer, chat: Elsewhere): Promise<GroupProfileView> {
    const latest = chat.standing.profile;
    let kept = chat.profile;
    if (
      !kept ||
      kept.number !== latest?.number ||
      kept.key.envelope.keyId !== latest.keyId
    ) {
      kept = await this.relay(user, chat, 'GET', '/profile', profileWireSchema);
      await this.db
        .getRepository(RemoteGroupChat)
        .update(
          { actorId: user.actorId, chatId: chat.chatId, ownerId: chat.ownerId },
          { profile: kept },
        );
    }
    return { ...kept, records: await this.records(user, kept.records) };
  }

  async putProfile(
    user: Viewer,
    chat: Elsewhere,
    input: PutGroupProfileInput,
  ): Promise<void> {
    const body = { ...input, ciphertext: text(input.ciphertext) };
    await this.relay(user, chat, 'PUT', '/profile', null, { body });
  }

  async recordsOf(
    user: Viewer,
    chat: Elsewhere,
    body: GroupRecordsInput,
  ): Promise<GroupRecordList> {
    const { items } = await this.relay(
      user,
      chat,
      'POST',
      '/records',
      recordsWireSchema,
      { ...KEYS, body },
    );
    return { items: await this.records(user, items) };
  }

  /**
   * The marks are the person's own, made by their devices: they stay here.
   * Someone this server can't read, silent or blocked, has nothing here to
   * keep one by: the devices meet them again, and the group still opens.
   */
  async trust(user: Viewer, { items }: GroupTrustInput): Promise<void> {
    const actors = await this.actorsAt(items.map((one) => one.actor));
    await this.accounts.putMarks(
      user.actorId,
      items.flatMap(({ actor, keyVersion, mark }) => {
        const subject = actors.get(actor);
        return subject ? { subjectActorId: subject.id, keyVersion, mark } : [];
      }),
    );
  }

  async page(
    user: Viewer,
    chat: Elsewhere,
    { before, after, limit }: MessagePageQuery,
  ): Promise<GroupMessagePage> {
    const query = new URLSearchParams({ limit: `${limit}` });
    if (before) query.set('before', before);
    if (after) query.set('after', after);
    const { people, ...page } = await this.relay(
      user,
      chat,
      'GET',
      `/messages?${query}`,
      pageWireSchema,
      PAGE,
    );
    return { ...page, people: [...(await this.people(people)).values()] };
  }

  async send(
    user: Viewer,
    chat: Elsewhere,
    input: SendGroupMessageInput,
  ): Promise<GroupMessageView> {
    const body = { ...input, ciphertext: text(input.ciphertext) };
    const message = await this.relay(
      user,
      chat,
      'POST',
      '/messages',
      messageWireSchema,
      { body },
    );
    this.record(user, chat, 'group_chat.message_sent', message.id);
    return message;
  }

  async remove(
    user: Viewer,
    chat: Elsewhere,
    messageId: string,
  ): Promise<void> {
    await this.relay(user, chat, 'DELETE', `/messages/${messageId}`, null);
    this.record(user, chat, 'message.deleted', messageId);
  }

  react(
    user: Viewer,
    chat: Elsewhere,
    messageId: string,
    input: ReactInGroupInput,
  ): Promise<GroupReactionList> {
    const body = { ...input, ciphertext: text(input.ciphertext) };
    return this.reactions(user, chat, 'PUT', `${messageId}/reaction`, body);
  }

  unreact(
    user: Viewer,
    chat: Elsewhere,
    messageId: string,
  ): Promise<GroupReactionList> {
    return this.reactions(user, chat, 'DELETE', `${messageId}/reaction`);
  }

  reactionsTo(
    user: Viewer,
    chat: Elsewhere,
    messageId: string,
  ): Promise<GroupReactionList> {
    return this.reactions(user, chat, 'GET', `${messageId}/reactions`);
  }

  /**
   * A request about the chat to its server. Silence is this server's 502;
   * a chat that is not theirs any more is asked for itself, and goes.
   */
  async relay<S extends z.ZodType>(
    user: Viewer,
    { owner, chatId }: Elsewhere,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    schema: S | null,
    options?: AskOptions,
  ): Promise<z.infer<S>> {
    const ask = <T extends z.ZodType>(
      ...[how, where, as, more]: [typeof method, string, T | null, AskOptions?]
    ) =>
      this.remote.ask(user, owner, how, `/chats/${chatId}${where}`, as, more);
    try {
      return await ask(method, path, schema, options);
    } catch (error) {
      if (error instanceof Unreachable) throw chatServerSilent(owner.domain);
      if (isUnavailable(error))
        await ask('GET', '', detailsWireSchema, KEYS).catch(
          async (again: unknown) => {
            if (isUnavailable(again)) await this.gone(user, owner, chatId);
          },
        );
      throw error;
    }
  }

  private async gone(
    user: Viewer,
    owner: Actor,
    chatId: string,
  ): Promise<void> {
    const { affected } = await this.db
      .getRepository(RemoteGroupChat)
      .delete({ actorId: user.actorId, chatId, ownerId: owner.id });
    if (affected)
      this.remote.tell({ chatId, actorIds: [user.actorId], what: 'changed' });
  }

  /** A request that changes only where the person stands, which it answers. */
  private async stand(
    user: Viewer,
    chat: Elsewhere,
    method: 'POST' | 'PUT',
    path: string,
    body: object,
  ): Promise<void> {
    const { at, now } = await this.relay(
      user,
      chat,
      method,
      path,
      groupStandingAnswerSchema,
      { body },
    );
    await this.stands(user, chat, at, now);
  }

  private keep(
    user: Viewer,
    chat: Elsewhere,
    at: string,
    now: ChatWire,
  ): Promise<Taken> {
    return this.stands(user, chat, at, standingOf(now), now.invite);
  }

  private stands(
    user: Viewer,
    { owner, chatId, groupId }: Elsewhere,
    at: string,
    now: GroupStanding,
    invite?: ChatWire['invite'],
  ): Promise<Taken> {
    return this.remote.take(owner, user.actorId, {
      chatId,
      groupId,
      at,
      now,
      invite,
    });
  }

  private async reactions(
    user: Viewer,
    chat: Elsewhere,
    method: 'GET' | 'PUT' | 'DELETE',
    path: string,
    body?: object,
  ): Promise<GroupReactionList> {
    const { items, people } = await this.relay(
      user,
      chat,
      method,
      `/messages/${path}`,
      reactionsWireSchema,
      { body },
    );
    return { items, people: [...(await this.people(people)).values()] };
  }

  /**
   * Records as that server has them, with the person's own marks. Of
   * people of this server the record is this one's: nobody else's word
   * is needed about them.
   */
  private async records(
    user: Viewer,
    wire: readonly RecordWire[],
  ): Promise<KeyRecordView[]> {
    const actors = await this.actorsAt(wire.map(({ record }) => record.actor));
    const known = [...actors.values()];
    const [marks, own] = await Promise.all([
      this.accounts.marks(
        user.actorId,
        known.map((actor) => actor.id),
      ),
      this.accounts.records(
        user.actorId,
        wire.flatMap(({ record: { actor: uri, keyVersion } }) => {
          const actor = actors.get(uri);
          return actor?.domain === null ? { actor, keyVersion } : [];
        }),
      ),
    ]);
    return wire.flatMap(({ record }) => {
      const actor = actors.get(record.actor);
      if (actor?.domain === null)
        return (
          own.find(
            (one) =>
              one.record.actor === record.actor &&
              one.record.keyVersion === record.keyVersion,
          ) ?? []
        );
      return { record, marks: (actor && marks.get(actor.id)) ?? [] };
    });
  }

  /** People by their address, as this server knows them or can read them now. */
  private async actorsAt(uris: readonly string[]): Promise<Map<string, Actor>> {
    const budget = new Budget(PEOPLE_MS);
    const found = await inTurns([...new Set(uris)], AT_ONCE, async (uri) => ({
      uri,
      actor: await this.between.actorAt(uri, budget),
    }));
    return new Map(
      found.flatMap(({ uri, actor }) => (actor ? [[uri, actor]] : [])),
    );
  }

  /**
   * How people here see who that server names, by address: as this server
   * shows them; someone it can't read, by the name that one gave, with
   * nothing vouched for and no picture.
   */
  private async people(
    wire: readonly PersonWire[],
  ): Promise<Map<string, ActorSummary>> {
    const actors = await this.actorsAt(wire.map((one) => one.url));
    const summaries = await this.profiles.summaries(
      [...actors.values()].map((actor) => actor.id),
    );
    return new Map(
      wire.map((one) => {
        const actor = actors.get(one.url);
        return [
          one.url,
          (actor && summaries.get(actor.id)) ?? unknownPerson(one),
        ];
      }),
    );
  }

  private async view(user: Viewer, chatId: string): Promise<GroupChatView> {
    const row = await this.db.getRepository(RemoteGroupChat).findOneBy({
      actorId: user.actorId,
      chatId,
    });
    const [view] = row ? await this.views(user, [row]) : [];
    if (!view) throw groupUnavailable();
    return view;
  }

  private async views(
    { actorId }: Viewer,
    rows: readonly RemoteGroupChat[],
  ): Promise<GroupChatView[]> {
    const ownerIds = [...new Set(rows.map((row) => row.ownerId))];
    const [owners, friends] = await Promise.all([
      this.profiles.summaries(ownerIds),
      this.follows.friendsAmong(actorId, ownerIds),
    ]);
    return rows.flatMap(({ chatId, groupId, ownerId, standing, invite }) => {
      const owner = owners.get(ownerId);
      if (!owner) return [];
      return {
        ...standing,
        id: chatId,
        groupId,
        owner,
        lastMessageAt: new Date(standing.lastMessageAt),
        invite: invite && { ...invite, fromFriend: friends.has(ownerId) },
      };
    });
  }

  private blocked(
    blockerActorId: string,
    blockedActorId: string,
  ): Promise<boolean> {
    return this.db.manager.existsBy(Block, { blockerActorId, blockedActorId });
  }

  private record(
    user: Viewer,
    { chatId }: Elsewhere,
    event: ActivityEvent,
    messageId?: string,
  ): void {
    this.activity.record(event, {
      userId: user.id ?? undefined,
      conversationId: chatId,
      messageId,
    });
  }

  private told(user: Viewer, chat: Elsewhere, event: ActivityEvent): void {
    this.record(user, chat, event);
    this.remote.tell({
      chatId: chat.chatId,
      actorIds: [user.actorId],
      what: 'changed',
    });
  }
}

/** Someone neither known here nor readable: only what tells them apart. */
function unknownPerson({
  id,
  url,
  username,
  displayName,
}: PersonWire): ActorSummary {
  return {
    id,
    type: 'person',
    username,
    handle: username && `@${username}@${new URL(url).host}`,
    displayName,
    verified: false,
    url,
    banned: false,
    avatar: null,
    persona: null,
  };
}
