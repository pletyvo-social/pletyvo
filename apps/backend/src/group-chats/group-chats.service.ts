import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { type ActivityEvent, ActivityLog } from '../common/activity-log.js';
import { Clock } from '../common/clock.js';
import { newId } from '../common/ids.js';
import type { Viewer } from '../common/viewer.js';
import { Block } from '../conversations/block.entity.js';
import {
  chatKeyInvalid,
  sendRefused,
} from '../conversations/conversation.errors.js';
import { formatRetention } from '../conversations/message-retention.js';
import { E2eeAccounts } from '../e2ee/e2ee-accounts.service.js';
import { notAvailable, setupRequired } from '../e2ee/e2ee.errors.js';
import { MAX_GROUP_MEMBERS } from '../e2ee/e2ee-sizes.js';
import { GroupPeers } from '../federation/group-peers.js';
import { serverUnreachable } from '../federation/remote-actors.js';
import { FollowsService } from '../follows/follows.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { MessagePeople } from '../messages/message-people.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { User } from '../users/user.entity.js';
import {
  GroupChat,
  GroupChatMember,
  GroupChatProfile,
  type GroupMemberState,
} from './group-chat.entity.js';
import {
  groupForbidden,
  groupFull,
  groupStale,
  groupUnavailable,
  memberExists,
  serverUnsupported,
} from './group-chat.errors.js';
import { GroupChatKeys } from './group-chat-keys.service.js';
import type {
  CreateGroupChatInput,
  GroupDeparture,
  GroupInviteInput,
  GroupNotificationsInput,
  InviteToGroupInput,
  RenewInvitesInput,
} from './group-chat.schemas.js';
import type {
  GroupChatDetails,
  GroupChatList,
  GroupChatView,
} from './group-chat.views.js';
import type { GroupStanding } from './group-chat-notice.js';
import { GroupFiles } from './group-files.service.js';
import { GroupRoster } from './group-roster.service.js';
import {
  INVITED_TO_GROUP,
  UNREAD_IN_GROUP,
  VISIBLE_IN_GROUP,
} from './group-unread.js';

interface ChatRow {
  actor_id: string;
  id: string;
  group_id: string;
  owner_id: string;
  roster: number;
  profile_number: number;
  state: GroupMemberState;
  muted: boolean;
  invite: GroupInviteInput | null;
  invite_profile: Buffer | null;
  member_count: number;
  unread: number;
  last_id: string | null;
  active_at: Date;
  profile_key_id: string | null;
  profile_known: number | null;
}

/** Group chats and who is in them. */
@Injectable()
export class GroupChatsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly roster: GroupRoster,
    private readonly keys: GroupChatKeys,
    private readonly actors: ActorsService,
    private readonly profiles: ProfilesService,
    private readonly follows: FollowsService,
    private readonly accounts: E2eeAccounts,
    private readonly files: GroupFiles,
    private readonly people: MessagePeople,
    private readonly peers: GroupPeers,
    private readonly urls: InstanceUrls,
    private readonly clock: Clock,
    private readonly activity: ActivityLog,
  ) {}

  async list(user: Viewer): Promise<GroupChatList> {
    return { items: await this.views(user.actorId, null) };
  }

  async details(user: Viewer, chatId: string): Promise<GroupChatDetails> {
    await this.roster.settle(chatId);
    const chat = await this.one(user, chatId);
    const people = (
      await this.db.getRepository(GroupChatMember).findBy({ chatId })
    ).filter(
      ({ actorId }) =>
        chat.state === 'member' ||
        actorId === user.actorId ||
        actorId === chat.owner.id,
    );
    const summaries = await this.profiles.summaries(
      people.map((one) => one.actorId),
    );
    return {
      chat,
      members: people
        .sort(
          (a, b) =>
            Number(b.actorId === chat.owner.id) -
              Number(a.actorId === chat.owner.id) ||
            (a.invite?.roster ?? 0) - (b.invite?.roster ?? 0),
        )
        .flatMap(({ actorId, state, keyVersion, invite }) => {
          const actor = summaries.get(actorId);
          return actor ? { actor, state, keyVersion, invite } : [];
        }),
    };
  }

  async create(
    user: Viewer,
    input: CreateGroupChatInput,
  ): Promise<GroupChatView> {
    const { groupId, key, profile } = input;
    const ownerId = user.actorId;
    const own = await this.accounts.current(ownerId);
    if (!own) throw setupRequired();
    const { id, made } = await this.db.transaction(async (tx) => {
      const id = newId();
      const { raw } = await tx
        .createQueryBuilder()
        .insert()
        .into(GroupChat)
        .values({ id, groupId, ownerId, profileKeyVersion: own.keyVersion })
        .orIgnore()
        .returning('id')
        .execute();
      if ((raw as unknown[]).length === 0) {
        // Sent again after a timeout, or someone else's id.
        const existing = await tx.findOneBy(GroupChat, { groupId, ownerId });
        if (!existing) throw chatKeyInvalid();
        return { id: existing.id, made: false };
      }
      const chat = await tx.findOneByOrFail(GroupChat, { id });
      const me = tx.create(GroupChatMember, {
        chatId: id,
        actorId: ownerId,
        state: 'member',
        keyVersion: own.keyVersion,
      });
      await tx.insert(GroupChatMember, me);
      await this.keys.store(tx, chat, [me], me, key);
      await tx.insert(GroupChatProfile, {
        keyId: key.envelope.keyId,
        number: 1,
        ciphertext: profile,
      });
      await this.roster.line(tx, id, { kind: 'created', senderId: ownerId });
      return { id, made: true };
    });
    if (made) this.told(user, id, 'group_chat.created', [ownerId]);
    return this.one(user, id);
  }

  /** The owner deletes the chat, with all in it, for everyone. */
  async remove(user: Viewer, chatId: string): Promise<void> {
    const actorIds = await this.db.transaction(async (tx) => {
      const { chat, people, me } = await this.roster.lock(
        tx,
        chatId,
        user.actorId,
        { invited: true },
      );
      if (me.actorId !== chat.ownerId) throw groupForbidden();
      await tx.delete(GroupChat, { id: chatId });
      await this.roster.pass(
        tx,
        chat,
        people.map((one) => one.actorId),
        { what: 'changed' },
      );
      return this.roster.toTell(tx, chat, people);
    });
    await this.files.sweep();
    this.told(user, chatId, 'group_chat.deleted', actorIds);
  }

  /**
   * The owner invites someone with messages on, a friend or not, of this
   * server or by their address on another Pletyvo server: joining is up to
   * that person. If they blocked the owner, they never see the invitation,
   * and the owner is not told; on another server, that one sees to it.
   */
  async invite(
    user: User,
    chatId: string,
    { username, invite, profile }: InviteToGroupInput,
  ): Promise<void> {
    const target = await this.person(user, username);
    const { others, invited } = await this.db.transaction(async (tx) => {
      const { chat, people, me } = await this.roster.lock(
        tx,
        chatId,
        user.actorId,
      );
      if (me.actorId !== chat.ownerId) throw groupForbidden();
      if (!target || target.type !== 'person') throw groupUnavailable();
      if (people.some((one) => one.actorId === target.id)) throw memberExists();
      if (await this.blocked(tx, chat.ownerId, target.id))
        throw sendRefused('blocked_by_sender');
      const unseen = await this.blocked(tx, target.id, chat.ownerId);
      const versions = await this.accounts.currentVersions([target.id], tx);
      const keyVersion = versions.get(target.id);
      if (!keyVersion) throw notAvailable();
      if (people.length >= MAX_GROUP_MEMBERS) throw groupFull();
      if (
        invite.groupId !== chat.groupId ||
        invite.ownerKeyVersion !== me.keyVersion ||
        invite.member !== target.uri ||
        invite.memberKeyVersion !== keyVersion ||
        // What an invitation is used up by is told from this number.
        invite.roster !== chat.roster
      )
        throw groupStale();
      await tx.insert(GroupChatMember, {
        chatId,
        actorId: target.id,
        state: 'invited',
        keyVersion,
        invite,
        inviteProfile: profile,
      });
      // One message for a server that has both: who is in is no news there.
      await this.roster.pass(
        tx,
        chat,
        [...people.map((one) => one.actorId), target.id],
        { what: 'invited', senderId: chat.ownerId },
      );
      return {
        others: await this.roster.toTell(tx, chat, people),
        invited: unseen
          ? null
          : await tx.findOneByOrFail(GroupChatMember, {
              chatId,
              actorId: target.id,
            }),
      };
    });
    this.told(user, chatId, 'group_chat.invited', others);
    if (!invited) return;
    const { actorId, preferenceId } = invited;
    this.roster.tell({
      chatId,
      actorIds: [actorId],
      what: 'invited',
      senderActorId: user.actorId,
      push: [{ actorId, preferenceId }],
    });
  }

  /**
   * Whom the owner names: someone here, or at an address on another
   * server that takes part in group chats, and can see the owner. The
   * owner's device has read their keys by then, so they are known here.
   */
  private async person(user: User, name: string): Promise<Actor | null> {
    const local = this.urls.localName(name);
    if (local !== null) return this.actors.findLocal(local);
    const [self, target] = await Promise.all([
      this.actors.findById(user.actorId),
      this.people.find(user, name, 'known'),
    ]);
    if (!self || target.domain === null) return target;
    await this.people.mayReach(self, target);
    const takesPart = await this.peers.status(target.domain, 'groupChats');
    if (takesPart === 'unknown') throw serverUnreachable();
    if (takesPart === 'no') throw serverUnsupported();
    return target;
  }

  /**
   * The owner signs their word for people again, with new keys of their
   * own: who joins later has never seen the old ones, and could check
   * nobody. Changes neither who is in nor the number of the list.
   */
  async renewInvites(
    user: Viewer,
    chatId: string,
    { items }: RenewInvitesInput,
  ): Promise<void> {
    await this.roster.settle(chatId);
    await this.db.transaction(async (tx) => {
      const { chat, people, me } = await this.roster.lock(
        tx,
        chatId,
        user.actorId,
      );
      if (me.actorId !== chat.ownerId) throw groupForbidden();
      for (const invite of items) {
        const person = people.find(
          (one) =>
            one.invite?.member === invite.member &&
            one.keyVersion === invite.memberKeyVersion,
        );
        if (
          !person ||
          invite.groupId !== chat.groupId ||
          invite.ownerKeyVersion !== me.keyVersion ||
          invite.roster !== chat.roster
        )
          throw groupStale();
        await tx.update(
          GroupChatMember,
          { chatId, actorId: person.actorId },
          { invite },
        );
      }
      // Another server shows its people the invitation it read.
      const waiting = people.filter((one) => one.state === 'invited');
      await this.roster.pass(
        tx,
        chat,
        waiting.map((one) => one.actorId),
        { what: 'changed' },
      );
    });
    this.activity.record('group_chat.invites_renewed', {
      userId: user.id ?? undefined,
      conversationId: chatId,
    });
  }

  /** An invited person joins, by their own choice alone. */
  async join(user: Viewer, chatId: string): Promise<GroupChatView> {
    await this.roster.settle(chatId);
    const joined = await this.db.transaction(async (tx) => {
      const { chat, people, me } = await this.roster.lock(
        tx,
        chatId,
        user.actorId,
        { invited: true },
      );
      if (me.state === 'member') return null;
      if (
        (await this.blocked(tx, chat.ownerId, me.actorId)) ||
        (await this.blocked(tx, me.actorId, chat.ownerId))
      )
        throw groupUnavailable();
      const joinedAfter = await this.roster.newest(tx, chatId);
      const line = await this.roster.line(tx, chatId, {
        kind: 'joined',
        senderId: me.actorId,
      });
      await tx.update(
        GroupChatMember,
        { chatId, actorId: me.actorId },
        { state: 'member', joinedAfter, lastReadMessageId: line },
      );
      await this.roster.changed(tx, chat);
      await this.roster.pass(
        tx,
        chat,
        people.map((one) => one.actorId),
        { what: 'changed' },
      );
      return this.roster.toTell(tx, chat, people);
    });
    if (joined) this.told(user, chatId, 'group_chat.joined', joined);
    return this.one(user, chatId);
  }

  /**
   * Someone goes, at once: a member by their own signed word or by the
   * owner's; an invited person by either's request alone.
   */
  async depart(
    user: Viewer,
    chatId: string,
    { memberId, proof }: GroupDeparture,
  ): Promise<void> {
    await this.roster.settle(chatId);
    const { event, actorIds } = await this.db.transaction(
      async (tx): Promise<{ event: ActivityEvent; actorIds: string[] }> => {
        const { chat, people, me } = await this.roster.lock(
          tx,
          chatId,
          user.actorId,
          { invited: true },
        );
        const self = memberId === me.actorId;
        // The owner doesn't leave: they delete the chat.
        if (memberId === chat.ownerId || (!self && me.actorId !== chat.ownerId))
          throw groupForbidden();
        const target = people.find((one) => one.actorId === memberId);
        if (!target) throw groupUnavailable();
        const gone = { chatId, actorId: memberId };
        await this.roster.pass(
          tx,
          chat,
          people.map((one) => one.actorId),
          { what: 'changed' },
        );
        const actorIds = await this.roster.toTell(tx, chat, people);
        if (target.state === 'invited') {
          await tx.delete(GroupChatMember, gone);
          return {
            event: self
              ? 'group_chat.invitation_declined'
              : 'group_chat.invitation_cancelled',
            actorIds,
          };
        }
        const uris = new Map(
          (await tx.findBy(Actor, { id: In([me.actorId, memberId]) })).map(
            (actor) => [actor.id, actor.uri],
          ),
        );
        // Also when they joined since: the owner's device asked without one.
        if (
          !proof ||
          proof.groupId !== chat.groupId ||
          proof.by !== uris.get(me.actorId) ||
          proof.byKeyVersion !== me.keyVersion ||
          proof.member !== uris.get(memberId) ||
          proof.memberKeyVersion !== target.keyVersion
        )
          throw groupStale();
        await tx.delete(GroupChatMember, gone);
        await this.roster.line(tx, chatId, {
          kind: self ? 'left' : 'removed',
          senderId: me.actorId,
          subjectId: self ? undefined : memberId,
          proof,
        });
        await this.roster.changed(tx, chat);
        return {
          event: self ? 'group_chat.left' : 'group_chat.member_removed',
          actorIds,
        };
      },
    );
    this.told(user, chatId, event, actorIds);
  }

  async notifications(
    user: Viewer,
    chatId: string,
    { muted }: GroupNotificationsInput,
  ): Promise<void> {
    const { affected } = await this.db
      .getRepository(GroupChatMember)
      .update(
        { chatId, actorId: user.actorId, state: 'member' },
        { muted, preferenceId: newId() },
      );
    if (!affected) throw groupUnavailable();
    this.told(user, chatId, muted ? 'group_chat.muted' : 'group_chat.unmuted', [
      user.actorId,
    ]);
  }

  private blocked(
    tx: EntityManager,
    blockerActorId: string,
    blockedActorId: string,
  ): Promise<boolean> {
    return tx.existsBy(Block, { blockerActorId, blockedActorId });
  }

  private told(
    user: Viewer,
    chatId: string,
    event: ActivityEvent,
    actorIds: string[],
  ): void {
    this.activity.record(event, {
      userId: user.id ?? undefined,
      conversationId: chatId,
    });
    this.roster.tell({ chatId, actorIds, what: 'changed' });
  }

  private async one(user: Viewer, chatId: string): Promise<GroupChatView> {
    const [chat] = await this.views(user.actorId, chatId);
    if (!chat) throw groupUnavailable();
    return chat;
  }

  /** Where each of these people stands in the chat, those who are in it or invited. */
  async standings(
    chatId: string,
    actorIds: readonly string[],
  ): Promise<Map<string, GroupStanding>> {
    const rows = await this.rows(actorIds, chatId);
    return new Map(
      rows.map((row) => {
        const { lastMessageAt, ...now } = this.standing(row);
        return [
          row.actor_id,
          { ...now, lastMessageAt: lastMessageAt.toISOString() },
        ];
      }),
    );
  }

  /** The chats of `actorIds`, or this one; the latest active first. */
  private rows(
    actorIds: readonly string[],
    chatId: string | null,
  ): Promise<ChatRow[]> {
    return this.db.query<ChatRow[]>(
      `SELECT m.actor_id, c.id, c.group_id, c.owner_id, c.roster, c.profile_number,
              m.state, m.muted, m.invite,
              CASE WHEN p.key_id IS NULL THEN m.invite_profile END AS invite_profile,
              (SELECT count(*)::int FROM group_chat_members x
                WHERE x.chat_id = c.id AND x.state = 'member') AS member_count,
              (SELECT count(*)::int FROM group_chat_messages g WHERE ${UNREAD_IN_GROUP}) AS unread,
              last.id AS last_id, COALESCE(last.created_at, m.created_at) AS active_at,
              p.key_id AS profile_key_id, p.number AS profile_known
         FROM group_chat_members m
         JOIN group_chats c ON c.id = m.chat_id
         LEFT JOIN LATERAL (
           SELECT g.id, g.created_at FROM group_chat_messages g
            WHERE ${VISIBLE_IN_GROUP} ORDER BY g.id DESC LIMIT 1) last ON true
         LEFT JOIN LATERAL (
           SELECT p.key_id, p.number
             FROM group_chat_keys k
             JOIN group_chat_key_wraps w ON w.key_id = k.id AND w.actor_id = m.actor_id AND w.key_version = m.key_version
             JOIN group_chat_profiles p ON p.key_id = k.id
            WHERE k.chat_id = c.id AND m.state = 'member'
            ORDER BY p.number DESC, k.created_at DESC, k.id DESC LIMIT 1) p ON true
        WHERE m.actor_id = ANY($1) AND ($3::uuid IS NULL OR c.id = $3)
          -- An invitation from someone they blocked is not shown to them.
          AND (m.state = 'member' OR ${INVITED_TO_GROUP})
        ORDER BY active_at DESC, c.id DESC`,
      [actorIds, new Date(this.clock.now()), chatId],
    );
  }

  private standing(row: ChatRow) {
    return {
      state: row.state,
      muted: row.muted,
      unreadCount: row.unread,
      roster: row.roster,
      memberCount: row.member_count,
      messageRetention: formatRetention(this.roster.retentionMinutes),
      lastMessageId: row.last_id,
      lastMessageAt: row.active_at,
      profileNumber: row.profile_number,
      profile:
        row.profile_key_id === null || row.profile_known === null
          ? null
          : { keyId: row.profile_key_id, number: row.profile_known },
    };
  }

  private async views(
    actorId: string,
    chatId: string | null,
  ): Promise<GroupChatView[]> {
    const rows = await this.rows([actorId], chatId);
    const ownerIds = [...new Set(rows.map((row) => row.owner_id))];
    const [owners, friends] = await Promise.all([
      this.profiles.summaries(ownerIds),
      this.follows.friendsAmong(actorId, ownerIds),
    ]);
    return rows.flatMap((row) => {
      const owner = owners.get(row.owner_id);
      if (!owner) return [];
      return {
        id: row.id,
        groupId: row.group_id,
        owner,
        ...this.standing(row),
        invite:
          row.invite && row.invite_profile
            ? {
                invite: row.invite,
                profile: row.invite_profile.toString('base64url'),
                fromFriend: friends.has(row.owner_id),
              }
            : null,
      };
    });
  }
}
