import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActivityLog } from '../common/activity-log.js';
import { Clock } from '../common/clock.js';
import type { Viewer } from '../common/viewer.js';
import { chatKeyInvalid } from '../conversations/conversation.errors.js';
import { E2eeAccounts } from '../e2ee/e2ee-accounts.service.js';
import { notAvailable } from '../e2ee/e2ee.errors.js';
import { KEM_CIPHERTEXT_BYTES } from '../e2ee/e2ee-sizes.js';
import {
  GroupChat,
  GroupChatKey,
  GroupChatKeyWrap,
  GroupChatMember,
  GroupChatProfile,
} from './group-chat.entity.js';
import {
  groupForbidden,
  groupStale,
  groupUnavailable,
} from './group-chat.errors.js';
import {
  GROUP_KEYS_MAX,
  type GroupKeyEnvelopeInput,
  type GroupKeyInput,
  type GroupRecordsInput,
  type GroupTrustInput,
  type PutGroupProfileInput,
} from './group-chat.schemas.js';
import type {
  GroupKeyList,
  GroupKeyView,
  GroupProfileView,
  GroupRecordList,
} from './group-chat.views.js';
import { GroupRoster } from './group-roster.service.js';

interface KeyRow {
  envelope: GroupKeyEnvelopeInput;
  wrap: Buffer;
}

const text = (bytes: Buffer) => bytes.toString('base64url');

function keyView({ envelope, wrap }: KeyRow): GroupKeyView {
  return {
    envelope,
    wrap: {
      kem: text(wrap.subarray(0, KEM_CIPHERTEXT_BYTES)),
      wrapped: text(wrap.subarray(KEM_CIPHERTEXT_BYTES)),
    },
  };
}

/**
 * The chat keys of group chats, the name and picture under them, and the
 * key records of a chat's people. The server holds keys it can't open and
 * makes sure of one thing: who each key is for.
 */
@Injectable()
export class GroupChatKeys {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly roster: GroupRoster,
    private readonly accounts: E2eeAccounts,
    private readonly activity: ActivityLog,
    private readonly clock: Clock,
  ) {}

  /** Keys the user has a wrap of: those of `ids`, or for the members now. */
  async list(
    user: Viewer,
    chatId: string,
    ids?: string[],
  ): Promise<GroupKeyList> {
    if (!ids) await this.roster.settle(chatId);
    const me = await this.member(user, chatId);
    const rows = await this.db.query<KeyRow[]>(
      `SELECT k.envelope, w.wrap
         FROM group_chat_keys k
         JOIN group_chat_key_wraps w ON w.key_id = k.id AND w.actor_id = $2 AND w.key_version = $3
        WHERE k.chat_id = $1
          AND CASE WHEN $4::uuid[] IS NULL
                THEN k.roster = (SELECT roster FROM group_chats WHERE id = $1)
                ELSE k.id = ANY($4) END
        ORDER BY k.created_at DESC, k.id DESC
        LIMIT ${GROUP_KEYS_MAX}`,
      [chatId, user.actorId, me.keyVersion, ids ?? null],
    );
    return { items: rows.toReversed().map(keyView) };
  }

  /** Stores a new chat key for exactly the members there are now. */
  async add(user: Viewer, chatId: string, input: GroupKeyInput): Promise<void> {
    await this.roster.settle(chatId);
    const actorIds = await this.db.transaction(async (tx) => {
      const { chat, members, me } = await this.roster.lock(
        tx,
        chatId,
        user.actorId,
      );
      await this.store(tx, chat, members, me, input);
      const actorIds = members.map((one) => one.actorId);
      await this.roster.pass(tx, chat, actorIds, {
        what: 'key',
        keyId: input.envelope.keyId,
      });
      return actorIds;
    });
    this.activity.record('group_chat.key_added', {
      userId: user.id ?? undefined,
      conversationId: chatId,
    });
    const { keyId } = input.envelope;
    this.roster.tell({ chatId, actorIds, what: 'key', keyId });
  }

  /**
   * `add` within the caller's transaction. A key for another list of
   * members, or other versions of their keys, is refused (`groupStale`):
   * someone would be left out, or someone who left would read on.
   */
  async store(
    tx: EntityManager,
    chat: GroupChat,
    members: readonly GroupChatMember[],
    me: GroupChatMember,
    { envelope, wraps }: GroupKeyInput,
  ): Promise<void> {
    const actors = await tx.find(Actor, {
      select: { id: true, uri: true },
      where: { id: In(members.map((one) => one.actorId)) },
    });
    const byUri = new Map(
      actors.map((actor) => [
        actor.uri,
        members.find((one) => one.actorId === actor.id)!,
      ]),
    );
    if (
      envelope.groupId !== chat.groupId ||
      byUri.get(envelope.creator)?.actorId !== me.actorId ||
      wraps.length !== envelope.members.length
    )
      throw chatKeyInvalid();
    if (
      envelope.creatorKeyVersion !== me.keyVersion ||
      envelope.roster !== chat.roster ||
      envelope.members.length !== members.length ||
      !envelope.members.every(
        ({ member, keyVersion }) =>
          byUri.get(member)?.keyVersion === keyVersion,
      )
    )
      throw groupStale();
    const same = { id: envelope.keyId };
    const existing = await tx.findOneBy(GroupChatKey, same);
    if (existing) {
      // Sent again after a timeout: what was stored stays as it was.
      if (existing.chatId === chat.id && existing.creatorId === me.actorId)
        return;
      throw chatKeyInvalid();
    }
    await tx.insert(GroupChatKey, {
      ...same,
      chatId: chat.id,
      creatorId: me.actorId,
      roster: chat.roster,
      envelope,
      createdAt: new Date(this.clock.now()),
    });
    await tx.insert(
      GroupChatKeyWrap,
      wraps.map(({ kem, wrapped }, i) => ({
        keyId: envelope.keyId,
        actorId: byUri.get(envelope.members[i].member)!.actorId,
        keyVersion: envelope.members[i].keyVersion,
        wrap: Buffer.concat([
          Buffer.from(kem, 'base64url'),
          Buffer.from(wrapped, 'base64url'),
        ]),
      })),
    );
  }

  /** The latest name and picture the user can open, with what checks it. */
  async profile(user: Viewer, chatId: string): Promise<GroupProfileView> {
    const me = await this.member(user, chatId);
    const [row] = await this.db.query<
      (KeyRow & {
        number: number;
        ciphertext: Buffer;
        creator_id: string;
        owner_id: string;
        profile_key_version: number;
      })[]
    >(
      `SELECT p.number, p.ciphertext, k.envelope, k.creator_id, w.wrap, c.owner_id, c.profile_key_version
         FROM group_chats c
         JOIN group_chat_keys k ON k.chat_id = c.id
         JOIN group_chat_key_wraps w ON w.key_id = k.id AND w.actor_id = $2 AND w.key_version = $3
         JOIN group_chat_profiles p ON p.key_id = k.id
        WHERE c.id = $1
        ORDER BY p.number DESC, k.created_at DESC, k.id DESC
        LIMIT 1`,
      [chatId, user.actorId, me.keyVersion],
    );
    if (!row) throw groupUnavailable();
    const actors = await this.db.getRepository(Actor).findBy({
      id: In([row.creator_id, row.owner_id]),
    });
    const wanted = [
      { id: row.creator_id, keyVersion: row.envelope.creatorKeyVersion },
      { id: row.owner_id, keyVersion: row.profile_key_version },
    ].filter(
      (one, i, all) =>
        i === 0 || one.id !== all[0].id || one.keyVersion !== all[0].keyVersion,
    );
    return {
      number: row.number,
      ciphertext: text(row.ciphertext),
      key: keyView(row),
      records: await this.accounts.records(
        user.actorId,
        wanted.flatMap(({ id, keyVersion }) => {
          const actor = actors.find((one) => one.id === id);
          return actor ? { actor, keyVersion } : [];
        }),
      ),
    };
  }

  /**
   * The current name under one more key, from any member; or the next one,
   * from the owner. The server can't tell a wrong one from a right one:
   * devices check the owner's signature inside.
   */
  async putProfile(
    user: Viewer,
    chatId: string,
    { keyId, number, renames, ciphertext }: PutGroupProfileInput,
  ): Promise<void> {
    await this.roster.settle(chatId);
    const told = await this.db.transaction(async (tx) => {
      const { chat, members, me } = await this.roster.lock(
        tx,
        chatId,
        user.actorId,
      );
      if (renames && me.actorId !== chat.ownerId) throw groupForbidden();
      if (
        // Also a new name made before another device's was known.
        number !== chat.profileNumber + (renames ? 1 : 0) ||
        !(await tx.existsBy(GroupChatKey, {
          id: keyId,
          chatId,
          roster: chat.roster,
        }))
      )
        throw groupStale();
      const { raw } = await tx
        .createQueryBuilder()
        .insert()
        .into(GroupChatProfile)
        .values({ keyId, number, ciphertext })
        .orUpdate(['number', 'ciphertext'], ['key_id'], {
          overwriteCondition: {
            where: 'group_chat_profiles.number < EXCLUDED.number',
          },
        })
        .returning('key_id')
        .execute();
      // Another member was first to carry it over to this key.
      if ((raw as unknown[]).length === 0) return null;
      if (renames) {
        await tx.update(
          GroupChat,
          { id: chatId },
          { profileNumber: number, profileKeyVersion: me.keyVersion },
        );
        await this.roster.line(tx, chatId, {
          kind: 'renamed',
          senderId: me.actorId,
        });
      }
      const actorIds = members.map((one) => one.actorId);
      await this.roster.pass(tx, chat, actorIds, { what: 'changed' });
      return { actorIds, renames };
    });
    if (!told) return;
    if (told.renames)
      this.activity.record('group_chat.renamed', {
        userId: user.id ?? undefined,
        conversationId: chatId,
      });
    this.roster.tell({ chatId, actorIds: told.actorIds, what: 'changed' });
  }

  /** Key records of people of the chat, with the user's marks about them. */
  async records(
    user: Viewer,
    chatId: string,
    { of }: GroupRecordsInput,
  ): Promise<GroupRecordList> {
    const actors = await this.peopleOf(user, chatId, of);
    return {
      items: await this.accounts.records(
        user.actorId,
        of.flatMap(({ actor: uri, keyVersion }) => {
          const actor = actors.get(uri);
          return actor ? { actor, keyVersion } : [];
        }),
      ),
    };
  }

  /** Keeps the user's marks that they accept these keys of these people. */
  async trust(
    user: Viewer,
    chatId: string,
    { items }: GroupTrustInput,
  ): Promise<void> {
    const actors = await this.peopleOf(user, chatId, items);
    const marks = items.map(({ actor: uri, keyVersion, mark }) => {
      const actor = actors.get(uri);
      if (!actor) throw notAvailable();
      return { actor, keyVersion, mark };
    });
    // A mark is about a record the user's device was handed.
    const known = await this.accounts.records(user.actorId, marks);
    if (known.length !== marks.length) throw notAvailable();
    await this.accounts.putMarks(
      user.actorId,
      marks.map(({ actor, keyVersion, mark }) => ({
        subjectActorId: actor.id,
        keyVersion,
        mark,
      })),
    );
  }

  /**
   * Which of these people the user meets in the chat, by actor URI: who is
   * in it or invited, made a key of it, or wrote in it and left. Someone
   * who is only invited meets the owner.
   */
  private async peopleOf(
    user: Viewer,
    chatId: string,
    of: readonly { actor: string }[],
  ): Promise<Map<string, Actor>> {
    const me = await this.member(user, chatId, { invited: true });
    if (of.length === 0) return new Map();
    const actors = await this.db
      .getRepository(Actor)
      .createQueryBuilder('a')
      .where('a.uri IN (:...uris)', { uris: of.map((one) => one.actor) })
      .andWhere(
        me.state === 'invited'
          ? 'a.id = (SELECT owner_id FROM group_chats WHERE id = :chatId)'
          : `(a.id IN (SELECT actor_id FROM group_chat_members WHERE chat_id = :chatId)
              OR a.id IN (SELECT creator_id FROM group_chat_keys WHERE chat_id = :chatId)
              OR a.id IN (SELECT sender_id FROM group_chat_messages WHERE chat_id = :chatId))`,
        { chatId },
      )
      .getMany();
    return new Map(actors.map((actor) => [actor.uri, actor]));
  }

  private async member(
    user: Viewer,
    chatId: string,
    { invited = false } = {},
  ): Promise<GroupChatMember> {
    const me = await this.db
      .getRepository(GroupChatMember)
      .findOneBy({ chatId, actorId: user.actorId });
    if (!me || (me.state === 'invited' && !invited)) throw groupUnavailable();
    return me;
  }
}
