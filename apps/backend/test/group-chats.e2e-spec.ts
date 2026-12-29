import { Logger } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  groupInviteToJson,
  sealGroupProfile,
  signGroupInvite,
  signGroupProfile,
  toBase64Url,
} from '@pletyvo/e2ee';
import { DataSource } from 'typeorm';
import {
  GROUP_CHAT_TOLD,
  type GroupChatNotice,
} from '../src/group-chats/group-chat.events.js';
import { GroupMessagesCleanup } from '../src/group-chats/group-messages.cleanup.js';
import { OpaqueFiles } from '../src/media/opaque-files.js';
import { PushSubscriptionsService } from '../src/notifications/push-subscriptions.service.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { Device, type Person } from './support/e2ee-device.js';
import { type ChatJson, GroupDevice, GROUPS } from './support/group-device.js';

describe('Group chats (e2e)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.app.close();
  });

  const db = () => t.app.get(DataSource);

  /** Someone with messages on, by the name the lines of a chat show. */
  async function person(): Promise<GroupDevice> {
    return new GroupDevice(t, await Device.setUp(t, await registerUser(t)));
  }
  const nameOf = (who: GroupDevice) => who.device.person.account.username;

  async function befriend(a: Person, b: Person): Promise<void> {
    await t
      .http()
      .post('/api/v1/friends/requests')
      .set(a.auth)
      .send({ address: b.account.username })
      .expect(200);
    await t
      .http()
      .post(`/api/v1/friends/requests/${a.account.username}/accept`)
      .set(b.auth)
      .expect(200);
  }

  /** A group of the first person's that the others have joined. */
  async function groupOf(count: number) {
    const people = await Promise.all(Array.from({ length: count }, person));
    const [owner, ...others] = people;
    const chat = await owner.create();
    for (const other of others) await add(owner, chat, other);
    return { people, owner, others, chat };
  }
  async function add(owner: GroupDevice, chat: ChatJson, other: GroupDevice) {
    await befriend(owner.device.person, other.device.person);
    await owner.invite(chat, other.device);
    await other.join(chat);
  }

  const code = (response: { body: { errorCode?: string } }) =>
    response.body.errorCode;

  describe('people', () => {
    it('shows an invitation with its name, and lets the person in without the owner', async () => {
      const [alice, bob] = await Promise.all([person(), person()]);
      const chat = await alice.create('Вʼязальниці');
      expect(chat).toMatchObject({
        state: 'member',
        roster: 1,
        memberCount: 1,
        muted: false,
        unreadCount: 0,
        messageRetention: '90d',
      });
      await befriend(alice.device.person, bob.device.person);
      await alice.invite(chat, bob.device);

      const [invited] = await bob.list();
      expect(invited).toMatchObject({
        id: chat.id,
        state: 'invited',
        lastMessageId: null,
      });
      expect(invited.owner.username).toBe(nameOf(alice));
      // By when they were invited, not by when the group was made.
      expect(Date.parse(invited.lastMessageAt)).toBeGreaterThan(
        Date.parse(chat.lastMessageAt),
      );
      expect(await bob.invitedTo(invited)).toBe('Вʼязальниці');
      // Not a member yet: nothing of the chat is theirs to read or write.
      for (const path of ['/messages', '/keys', '/profile'])
        await bob.get(`/${chat.id}${path}`).expect(404);

      const joined = await bob.join(chat);
      expect(joined).toMatchObject({ state: 'member', roster: 2 });
      // Again: a request repeated after a timeout.
      expect((await bob.join(chat)).roster).toBe(2);
      expect((await bob.list())[0].lastMessageId).toBe(joined.lastMessageId);
      await bob.send(chat, 'Привіт!');
      const [{ id: newest }] = (
        await bob.get(`/${chat.id}/messages?limit=1`).expect(200)
      ).body.items;
      expect(newest).not.toBe(joined.lastMessageId);
      expect((await alice.list())[0].lastMessageId).toBe(newest);
      expect(await alice.read(chat)).toEqual([
        `(${nameOf(alice)} created)`,
        `(${nameOf(bob)} joined)`,
        `${nameOf(bob)}: Привіт!`,
      ]);
    });

    it('is known to nobody else', async () => {
      const { chat } = await groupOf(1);
      const outsider = await person();
      expect(await outsider.list()).toEqual([]);
      const refused = [
        outsider.get(`/${chat.id}`),
        outsider.get(`/${chat.id}/messages`),
        outsider.get(`/${chat.id}/keys`),
        outsider.get(`/${chat.id}/profile`),
        outsider.post(`/${chat.id}/join`),
        outsider.post(`/${chat.id}/records`, { of: [] }),
        outsider.put(`/${chat.id}/notifications`, { muted: true }),
        outsider.delete(`/${chat.id}`),
      ];
      for (const response of await Promise.all(refused)) {
        expect(response.status).toBe(404);
        expect(code(response)).toBe('GROUP_CHAT_UNAVAILABLE');
      }
    });

    it('invites anyone here with messages on, a friend or not, each once, and only by its owner', async () => {
      const { owner, others, chat } = await groupOf(2);
      const [bob] = others;
      const stranger = await person();
      const silent = await registerUser(t);
      const invite = async (by: GroupDevice, body: object) =>
        by.post(`/${chat.id}/invitations`, body);

      const strange = await owner.invitation(chat, stranger.device);
      const without = await invite(owner, {
        ...strange,
        username: silent.account.username,
      });
      expect([without.status, code(without)]).toEqual([
        404,
        'E2EE_NOT_AVAILABLE',
      ]);
      const nobody = await invite(owner, { ...strange, username: 'no.one' });
      expect(code(nobody)).toBe('GROUP_CHAT_UNAVAILABLE');
      expect((await invite(bob, strange)).status).toBe(403);
      // Signed for a list that has changed since.
      const old = groupInviteToJson(
        signGroupInvite({
          groupId: chat.groupId,
          owner: owner.holder,
          member: stranger.device.record,
          roster: 1,
        }),
      );
      expect(code(await invite(owner, { ...strange, invite: old }))).toBe(
        'GROUP_CHAT_STALE',
      );
      expect((await invite(owner, strange)).status).toBe(204);
      expect(code(await invite(owner, strange))).toBe(
        'GROUP_CHAT_MEMBER_EXISTS',
      );

      expect((await stranger.list())[0].invite!.fromFriend).toBe(false);
      await befriend(owner.device.person, stranger.device.person);
      expect((await stranger.list())[0].invite!.fromFriend).toBe(true);
      await stranger.join(chat);
      expect((await owner.details(chat.id)).chat.memberCount).toBe(3);
    });

    it('keeps an invitation from someone who blocked the owner, and does not tell of it', async () => {
      const { owner, chat } = await groupOf(1);
      const [before, after] = await Promise.all([person(), person()]);
      const block = (who: GroupDevice, whom: GroupDevice) =>
        t
          .http()
          .put(`/api/v1/blocks/${nameOf(whom)}`)
          .set(who.device.person.auth)
          .expect((response) => expect(response.status).toBeLessThan(300));

      await block(before, owner);
      await owner.invite(chat, before.device);
      await owner.invite(chat, after.device);
      expect(await after.list()).toHaveLength(1);
      await block(after, owner);
      for (const who of [before, after]) {
        expect(await who.list()).toEqual([]);
        await who.get(`/${chat.id}`).expect(404);
        await who.post(`/${chat.id}/join`).expect(404);
      }
      const { members } = await owner.details(chat.id);
      expect(members.map((member) => member.state)).toEqual([
        'member',
        'invited',
        'invited',
      ]);

      const blocked = await person();
      await block(owner, blocked);
      const refused = await owner.post(
        `/${chat.id}/invitations`,
        await owner.invitation(chat, blocked.device),
      );
      expect([refused.status, code(refused)]).toEqual([
        403,
        'MESSAGES_BLOCKED_BY_YOU',
      ]);
    });

    it('tells someone who blocked the owner of nothing that changes in the group', async () => {
      const { owner, others, chat } = await groupOf(2);
      const [bob] = others;
      const [carol, dave] = await Promise.all([person(), person()]);
      await owner.invite(chat, carol.device);
      await t
        .http()
        .put(`/api/v1/blocks/${nameOf(owner)}`)
        .set(carol.device.person.auth)
        .expect((response) => expect(response.status).toBeLessThan(300));
      const [{ id: carolId }] = await db().query(
        'SELECT id FROM actors WHERE uri = $1',
        [carol.device.actor],
      );
      const heard: GroupChatNotice[] = [];
      const listen = (notice: GroupChatNotice) => heard.push(notice);
      t.app.get(EventEmitter2).on(GROUP_CHAT_TOLD, listen);
      const { members } = await owner.details(chat.id);
      const invitedId = members.find((one) => one.state === 'invited')!.actor
        .id;
      for (const change of [
        () => owner.invite(chat, dave.device),
        () => dave.join(chat),
        () => bob.device.reset(),
        () =>
          owner
            .post(`/${chat.id}/departures`, {
              memberId: invitedId,
              proof: null,
            })
            .expect(204),
        async () => {
          await owner.invite(chat, carol.device);
          await owner.delete(`/${chat.id}`).expect(204);
        },
      ]) {
        heard.splice(0);
        await change();
        await vi.waitFor(() => expect(heard).not.toHaveLength(0));
        expect(heard.flatMap((notice) => notice.actorIds)).not.toContain(
          carolId,
        );
      }
      t.app.get(EventEmitter2).off(GROUP_CHAT_TOLD, listen);
    });

    it('takes 100 people, invited ones too, and a key for all of them', async () => {
      const { owner, chat } = await groupOf(1);
      const [record] = await db().query(
        `SELECT actor_id FROM e2ee_accounts a JOIN actors x ON x.id = a.actor_id WHERE x.uri = $1`,
        [owner.device.actor],
      );
      await db().query(
        `WITH made AS (
           INSERT INTO actors (type, username, domain, uri, inbox_url)
           SELECT 'person', 'crowd' || i, 'crowd.example', 'https://crowd.example/users/' || lpad(i::text, 3, '0'), 'https://crowd.example/inbox/' || i
             FROM generate_series(1, 99) i RETURNING id),
         keyed AS (
           INSERT INTO e2ee_accounts (actor_id, key_version, signing_key, encryption_key, signature, current)
           SELECT made.id, 1, a.signing_key, a.encryption_key, a.signature, true
             FROM made, e2ee_accounts a WHERE a.actor_id = $2)
         INSERT INTO group_chat_members (chat_id, actor_id, state, key_version)
         SELECT $1, id, 'member', 1 FROM made`,
        [chat.id, record.actor_id],
      );
      const late = await person();
      await befriend(owner.device.person, late.device.person);
      const full = await owner.post(
        `/${chat.id}/invitations`,
        await owner.invitation(chat, late.device),
      );
      expect([full.status, code(full)]).toEqual([409, 'GROUP_CHAT_FULL']);

      const { members, chat: now } = await owner.details(chat.id);
      expect(members).toHaveLength(100);
      const bytes = (length: number) =>
        randomBytes(length).toString('base64url');
      const uris = members.map((member) => member.actor.url).sort();
      await owner
        .post(`/${chat.id}/keys`, {
          envelope: {
            v: 1,
            groupId: chat.groupId,
            keyId: randomUUID(),
            creator: owner.device.actor,
            creatorKeyVersion: 1,
            createdAt: new Date().toISOString(),
            roster: now.roster,
            members: uris.map((member) => ({
              member,
              keyVersion: 1,
              wrap: bytes(32),
            })),
            signature: bytes(3373),
          },
          wraps: uris.map(() => ({ kem: bytes(1120), wrapped: bytes(60) })),
        })
        .expect(204);
    });

    it('is over at once for who leaves, with their own word for it', async () => {
      const { owner, others, chat } = await groupOf(3);
      const [bob, carol] = others;
      const word = await bob.departure(chat, bob.device);
      const unsigned = await bob.post(`/${chat.id}/departures`, {
        ...word,
        proof: null,
      });
      expect(code(unsigned)).toBe('GROUP_CHAT_STALE');
      // Without the list of members, which their id is in: "me" will do.
      await bob
        .post(`/${chat.id}/departures`, { ...word, memberId: null })
        .expect(204);

      expect(await bob.list()).toEqual([]);
      await bob.get(`/${chat.id}/messages`).expect(404);
      // Nobody waits for the owner: who writes next makes the new key.
      await carol.send(chat, 'Без Боба');
      expect((await owner.read(chat)).slice(-2)).toEqual([
        `(${nameOf(bob)} left)`,
        `${nameOf(carol)}: Без Боба`,
      ]);
      const { items } = await owner.page(chat);
      expect(items[1].event?.proof).toEqual(word.proof);
    });

    it('is over at once for who the owner removes; nobody else removes anyone', async () => {
      const { owner, others, chat } = await groupOf(3);
      const [bob, carol] = others;
      const refused = await bob.post(
        `/${chat.id}/departures`,
        await bob.departure(chat, carol.device),
      );
      expect(refused.status).toBe(403);
      await owner
        .post(
          `/${chat.id}/departures`,
          await owner.departure(chat, carol.device),
        )
        .expect(204);
      await carol.get(`/${chat.id}`).expect(404);
      expect((await bob.read(chat)).at(-1)).toBe(
        `(${nameOf(owner)} removed ${nameOf(carol)})`,
      );
      // The owner can't leave their own group: they delete it.
      const own = await owner.post(
        `/${chat.id}/departures`,
        await owner.departure(chat, owner.device),
      );
      expect(own.status).toBe(403);
      await bob.delete(`/${chat.id}`).expect(403);
      await owner.delete(`/${chat.id}`).expect(204);
      expect(await bob.list()).toEqual([]);
    });

    it('declines and takes back an invitation without a trace', async () => {
      const [alice, bob] = await Promise.all([person(), person()]);
      const chat = await alice.create();
      await befriend(alice.device.person, bob.device.person);
      for (const by of [alice, bob]) {
        await alice.invite(chat, bob.device);
        const { members } = await alice.details(chat.id);
        const memberId = members.find((m) => m.state === 'invited')!.actor.id;
        await by
          .post(`/${chat.id}/departures`, { memberId, proof: null })
          .expect(204);
        expect(await bob.list()).toEqual([]);
      }
      expect(await alice.read(chat)).toEqual([`(${nameOf(alice)} created)`]);
      expect((await alice.details(chat.id)).chat.roster).toBe(1);
    });

    it('drops who starts over with new keys, and keeps an owner who does', async () => {
      const { owner, others, chat } = await groupOf(3);
      const [bob, carol] = others;
      await bob.device.reset();
      const { chat: after, members } = await carol.details(chat.id);
      expect(members).toHaveLength(2);
      expect(after.roster).toBe(4);
      expect(await bob.list()).toEqual([]);
      expect((await carol.read(chat)).at(-1)).toBe(`(${nameOf(bob)} new_keys)`);

      await owner.device.reset();
      const { chat: kept, members: left } = await carol.details(chat.id);
      expect(kept.roster).toBe(5);
      expect(
        left.find((member) => member.actor.url === owner.device.actor),
      ).toMatchObject({ state: 'member', keyVersion: 2 });
      // Its invitations were signed with the keys that are gone: the owner
      // signs them again, or a later member could check none of them.
      const again = groupInviteToJson(
        signGroupInvite({
          groupId: chat.groupId,
          owner: owner.holder,
          member: carol.device.record,
          roster: kept.roster,
        }),
      );
      await carol
        .put(`/${chat.id}/invitations`, { items: [again] })
        .expect(403);
      await owner
        .put(`/${chat.id}/invitations`, { items: [again] })
        .expect(204);
      const renewed = (await carol.details(chat.id)).members.find(
        (member) => member.actor.url === carol.device.actor,
      );
      expect(renewed?.invite).toEqual(again);
    });
  });

  describe('keys and the name', () => {
    it('takes messages only under a key of exactly the members there are', async () => {
      const { owner, others, chat } = await groupOf(2);
      const [bob] = others;
      const keyId = await owner.sendKey(chat);
      const carol = await person();
      const written = await owner.sealed(chat, keyId, 'Для двох');
      const forTwo = await bob.newKey(chat);
      await add(owner, chat, carol);

      const late = await owner.post(`/${chat.id}/messages`, written);
      expect([late.status, code(late)]).toEqual([409, 'GROUP_CHAT_STALE']);
      expect(code(await bob.post(`/${chat.id}/keys`, forTwo.body))).toBe(
        'GROUP_CHAT_STALE',
      );
      // The right number on the wrong list is refused all the same.
      const { chat: now } = await bob.details(chat.id);
      const claimed = {
        ...forTwo.body,
        envelope: { ...forTwo.body.envelope, roster: now.roster },
      };
      expect(code(await bob.post(`/${chat.id}/keys`, claimed))).toBe(
        'GROUP_CHAT_STALE',
      );
      await owner.send(chat, 'Для трьох');
      expect((await carol.read(chat)).at(-1)).toBe(
        `${nameOf(owner)}: Для трьох`,
      );
    });

    it('takes a key only from who made it', async () => {
      const { owner, others, chat } = await groupOf(2);
      const { body } = await owner.newKey(chat);
      const response = await others[0].post(`/${chat.id}/keys`, body);
      expect([response.status, code(response)]).toEqual([
        422,
        'CHAT_KEY_INVALID',
      ]);
    });

    it('is renamed by its owner, and any member carries the name to a new key', async () => {
      const { owner, others, chat } = await groupOf(2);
      const [bob] = others;
      const keyId = await owner.sendKey(chat);
      const seal = async (by: GroupDevice, key: string) =>
        toBase64Url(
          await sealGroupProfile({
            groupId: chat.groupId,
            chatKey: by.chatKeys.get(key)!,
            keyId: key,
            signed: by.signedProfile!,
          }),
        );
      owner.signedProfile = signGroupProfile({
        groupId: chat.groupId,
        owner: owner.holder,
        number: 2,
        profile: { name: 'Нова назва', avatar: null },
      });
      const renamed = {
        keyId,
        number: 2,
        renames: true,
        ciphertext: await seal(owner, keyId),
      };
      expect((await bob.put(`/${chat.id}/profile`, renamed)).status).toBe(403);
      await owner.put(`/${chat.id}/profile`, renamed).expect(204);
      expect(
        code(await owner.put(`/${chat.id}/profile`, { ...renamed, number: 4 })),
      ).toBe('GROUP_CHAT_STALE');
      // Another device of theirs, which has not seen the new name yet.
      const late = await owner.put(`/${chat.id}/profile`, renamed);
      expect([late.status, code(late)]).toEqual([409, 'GROUP_CHAT_STALE']);
      expect(await bob.name(chat)).toBe('Нова назва');
      expect((await bob.read(chat)).at(-1)).toBe(`(${nameOf(owner)} renamed)`);

      const carol = await person();
      await add(owner, chat, carol);
      await carol.get(`/${chat.id}/profile`).expect(404);
      const next = await bob.sendKey(chat);
      await bob
        .put(`/${chat.id}/profile`, {
          keyId: next,
          number: 2,
          renames: false,
          ciphertext: await seal(bob, next),
        })
        .expect(204);
      expect(await carol.name(chat)).toBe('Нова назва');
    });

    it('stores nothing a server could read', async () => {
      const { owner, chat } = await groupOf(2);
      await owner.send(chat, 'Таємниця');
      const rows = await db().query(
        `SELECT (SELECT string_agg(m::text, '') FROM group_chat_members m WHERE chat_id = $1)
           || (SELECT string_agg(m::text, '') FROM group_chat_messages m WHERE chat_id = $1)
           || (SELECT string_agg(k::text, '') FROM group_chat_keys k WHERE chat_id = $1) AS everything`,
        [chat.id],
      );
      const everything = rows[0].everything as string;
      for (const secret of ['Таємниця', 'Плетиво'])
        for (const form of ['utf8', 'hex', 'base64', 'base64url'] as const)
          expect(everything).not.toContain(Buffer.from(secret).toString(form));
      for (const key of owner.chatKeys.values())
        expect(everything).not.toContain(Buffer.from(key).toString('hex'));
    });
  });

  describe('messages', () => {
    it('pages both ways, and takes a repeated send once', async () => {
      const { owner, others, chat } = await groupOf(2);
      const [bob] = others;
      const sent = [];
      for (const text of ['1', '2', '3', '4'])
        sent.push(await owner.send(chat, text));
      const ids = sent.map((message) => message.id);
      const newest = await bob.page(chat, '?limit=2');
      expect(newest.items.map((row) => row.id)).toEqual([ids[3], ids[2]]);
      expect(newest.hasMore).toBe(true);
      expect(newest.items[0]).toMatchObject({
        conversationId: chat.id,
        senderUri: owner.device.actor,
        mine: false,
        event: null,
        attachments: [],
        reactions: [],
        retention: null,
      });
      const older = await bob.page(chat, `?limit=2&before=${ids[2]}`);
      expect(older.items.map((row) => row.id)).toEqual([ids[1], ids[0]]);
      const after = await bob.page(chat, `?after=${ids[1]}`);
      expect(after.items.map((row) => row.id)).toEqual([ids[2], ids[3]]);
      expect(after.people.map((one) => one.url)).toEqual([owner.device.actor]);

      const body = await owner.sealed(chat, await owner.sendKey(chat), 'Двічі');
      const first = await owner.post(`/${chat.id}/messages`, body).expect(200);
      const second = await owner.post(`/${chat.id}/messages`, body).expect(200);
      expect(second.body.id).toBe(first.body.id);
    });

    it('starts for each member where they joined, also the second time', async () => {
      const { owner, others, chat } = await groupOf(2);
      const [bob] = others;
      await owner.send(chat, 'Перше');
      const carol = await person();
      await add(owner, chat, carol);
      await owner.send(chat, 'Друге');
      const joined = `(${nameOf(carol)} joined)`;
      expect(await carol.read(chat)).toEqual([
        joined,
        `${nameOf(owner)}: Друге`,
      ]);
      await carol
        .post(
          `/${chat.id}/departures`,
          await carol.departure(chat, carol.device),
        )
        .expect(204);
      await bob.send(chat, 'Без Каті');
      await owner.invite(chat, carol.device);
      await carol.join(chat);
      expect(await carol.read(chat)).toEqual([joined]);
      const { items } = await owner.page(chat);
      await carol
        .post(`/${chat.id}/read`, { upTo: items.at(-1)!.id })
        .expect(404);
    });

    it('counts what is unread, and tells members only', async () => {
      const { owner, others, chat } = await groupOf(2);
      const [bob] = others;
      const outsider = await person();
      const heard: GroupChatNotice[] = [];
      const listen = (notice: GroupChatNotice) => heard.push(notice);
      t.app.get(EventEmitter2).on(GROUP_CHAT_TOLD, listen);
      const sent = await owner.send(chat, 'Раз');
      await owner.send(chat, 'Два');
      t.app.get(EventEmitter2).off(GROUP_CHAT_TOLD, listen);

      const messages = heard.filter((notice) => notice.what === 'message');
      expect(messages).toHaveLength(2);
      const outside = await db().query(
        'SELECT id FROM actors WHERE uri = ANY($1)',
        [[outsider.device.actor]],
      );
      expect(messages[0].actorIds).toHaveLength(2);
      expect(messages[0].actorIds).not.toContain(outside[0].id);

      const total = async () =>
        (
          await t
            .http()
            .get('/api/v1/conversations/unread-count')
            .set(bob.device.person.auth)
            .expect(200)
        ).body;
      expect((await bob.list())[0].unreadCount).toBe(2);
      expect((await owner.list())[0].unreadCount).toBe(0);
      expect(await total()).toMatchObject({ messages: 2, groups: 2 });
      await bob.post(`/${chat.id}/read`, { upTo: sent.id }).expect(204);
      expect((await bob.list())[0].unreadCount).toBe(1);
      // A muted group still shows its own count, and adds nothing to the total.
      await bob.put(`/${chat.id}/notifications`, { muted: true }).expect(204);
      expect((await bob.list())[0]).toMatchObject({
        muted: true,
        unreadCount: 1,
      });
      expect(await total()).toEqual({ messages: 0, requests: 0 });
      expect((await owner.list())[0].muted).toBe(false);
    });

    it('checks again when a push goes out: muted, read or gone meanwhile', async () => {
      const { owner, others, chat } = await groupOf(2);
      const [bob] = others;
      const pushes = t.app.get(PushSubscriptionsService);
      const [user] = await db().query(
        'SELECT u.id FROM users u JOIN actors a ON a.id = u.actor_id WHERE a.uri = $1',
        [bob.device.actor],
      );
      const mute = (muted: boolean) =>
        bob.put(`/${chat.id}/notifications`, { muted }).expect(204);
      const wanted = (messageId: string, since: string) =>
        pushes['groupWanted'](user.id, {
          chatId: chat.id,
          messageId,
          preferenceId: since,
        });
      const preference = async () =>
        (
          await db().query(
            `SELECT preference_id FROM group_chat_members m JOIN actors a ON a.id = m.actor_id
              WHERE chat_id = $1 AND a.uri = $2`,
            [chat.id, bob.device.actor],
          )
        )[0].preference_id as string;
      const { id } = await owner.send(chat, 'Раз');
      const before = await preference();
      expect(await wanted(id, before)).toBe(true);
      await mute(true);
      expect(await wanted(id, before)).toBe(false);
      // Unmuted again: what was written before that stays quiet.
      await mute(false);
      expect(await wanted(id, before)).toBe(false);
      expect(await wanted(id, await preference())).toBe(true);
      await bob.post(`/${chat.id}/read`, { upTo: id }).expect(204);
      expect(await wanted(id, await preference())).toBe(false);
    });

    it('goes for good when its time is up, with keys nobody needs', async () => {
      const { owner, others, chat } = await groupOf(2);
      const [bob] = others;
      await owner.send(chat, 'Старе');
      const carol = await person();
      await add(owner, chat, carol);
      await owner.send(chat, 'Для трьох');
      await db().query(
        `UPDATE group_chat_messages SET expires_at = now() WHERE chat_id = $1`,
        [chat.id],
      );
      await db().query(
        `UPDATE group_chat_keys SET created_at = created_at - interval '2 days' WHERE chat_id = $1`,
        [chat.id],
      );
      // Before the job has run, too.
      expect(await bob.read(chat)).toEqual([]);
      expect((await bob.list())[0].unreadCount).toBe(0);
      await t.app.get(GroupMessagesCleanup).run();
      await t.app.get(GroupMessagesCleanup).dropKeys();
      const [{ messages, keys }] = await db().query(
        `SELECT (SELECT count(*)::int FROM group_chat_messages WHERE chat_id = $1) AS messages,
                (SELECT array_agg(roster ORDER BY roster) FROM group_chat_keys WHERE chat_id = $1) AS keys`,
        [chat.id],
      );
      expect(messages).toBe(0);
      // The one in use stays, and the one that still holds the name.
      expect(keys).toEqual([1, 3]);
      expect(await owner.name(chat)).toBe('Плетиво');
      await bob.send(chat, 'Нове');
      expect(await owner.read(chat)).toEqual([`${nameOf(bob)}: Нове`]);
    });

    it('drops a key nobody needs once it is a day old, whatever expired by then', async () => {
      const { owner, chat } = await groupOf(2);
      await owner.send(chat, 'Старе');
      await add(owner, chat, await person());
      await owner.send(chat, 'Для трьох');
      const cleanup = t.app.get(GroupMessagesCleanup);
      const rosters = async () => {
        await cleanup.run();
        await cleanup.dropKeys();
        const [{ keys }] = await db().query(
          'SELECT array_agg(roster ORDER BY roster) AS keys FROM group_chat_keys WHERE chat_id = $1',
          [chat.id],
        );
        return keys as number[];
      };
      const age = () =>
        db().query(
          `UPDATE group_chat_keys SET created_at = created_at - interval '2 days' WHERE chat_id = $1`,
          [chat.id],
        );
      await db().query(
        `UPDATE group_chat_messages SET expires_at = now() WHERE chat_id = $1`,
        [chat.id],
      );
      expect(await rosters()).toEqual([1, 2, 3]);
      await age();
      expect(await rosters()).toEqual([1, 3]);
    });
  });

  describe('deleting, reactions and files', () => {
    /** What was told of while `work` ran, but for new chat keys. */
    async function heardOf(work: () => Promise<unknown>) {
      const heard: GroupChatNotice[] = [];
      const listen = (notice: GroupChatNotice) => heard.push(notice);
      t.app.get(EventEmitter2).on(GROUP_CHAT_TOLD, listen);
      await work();
      t.app.get(EventEmitter2).off(GROUP_CHAT_TOLD, listen);
      return heard.filter((notice) => notice.what !== 'key');
    }
    const actorId = async (who: GroupDevice) =>
      (
        await db().query('SELECT id FROM actors WHERE uri = $1', [
          who.device.actor,
        ])
      )[0].id as string;
    const linkOf = async (who: GroupDevice, chat: ChatJson, id: string) =>
      new URL(
        (await who.get(`/${chat.id}/attachments/${id}`).expect(200)).body.url,
      ).pathname;
    const photo = randomBytes(2_000);

    it('deletes a message for everyone, only by who sent it', async () => {
      const { owner, others, chat } = await groupOf(3);
      const [bob, carol] = others;
      const file = await bob.upload(chat, photo);
      const sent = await bob.send(chat, 'Зайве', [file]);
      await carol.react(chat, sent, '👍');
      const link = await linkOf(carol, chat, sent.attachments[0].id);
      const path = `/${chat.id}/messages/${sent.id}`;
      // Not even the owner deletes what someone else wrote.
      for (const other of [owner, carol])
        expect(code(await other.delete(path).expect(404))).toBe(
          'MESSAGE_NOT_FOUND',
        );
      const late = await person();
      await add(owner, chat, late);

      const heard = await heardOf(async () => {
        await bob.delete(path).expect(204);
        // Again: nothing more happens.
        await bob.delete(path).expect(204);
      });
      expect(heard).toHaveLength(1);
      expect(heard[0]).toMatchObject({ what: 'deleted', messageId: sent.id });
      expect(heard[0].actorIds).toHaveLength(3);
      expect(heard[0].actorIds).not.toContain(await actorId(late));

      const row = (await carol.page(chat)).items.find(
        (one) => one.id === sent.id,
      )!;
      expect(row).toMatchObject({
        ciphertext: null,
        attachments: [],
        reactions: [],
      });
      expect(row.deletedAt).not.toBeNull();
      expect((await carol.list())[0].unreadCount).toBe(0);
      await t.http().get(link).expect(404);
      expect(
        code(
          await carol
            .put(`${path}/reaction`, await carol.reaction(chat, sent, '👍'))
            .expect(404),
        ),
      ).toBe('MESSAGE_NOT_FOUND');
      // A line about the group is nobody's to delete.
      const line = (await owner.page(chat, '?limit=50')).items.find(
        (one) => one.event && one.mine,
      )!;
      await owner.delete(`/${chat.id}/messages/${line.id}`).expect(404);
    });

    it('keeps one reaction of each person, for those who see the message', async () => {
      const { owner, others, chat } = await groupOf(2);
      const [bob] = others;
      const sent = await owner.send(chat, 'Зустріч о 19:00?');
      const stale = await bob.reaction(chat, sent, '👎');
      const heard = await heardOf(async () => {
        await bob.react(chat, sent, '🤔');
        await bob.react(chat, sent, '👍');
      });
      expect(heard.map((notice) => notice.what)).toEqual([
        'reacted',
        'reacted',
      ]);
      const both = await owner.react(chat, sent, '🎉');
      expect(both.items.map((one) => one.mine)).toEqual([false, true]);
      expect(both.people).toHaveLength(2);
      expect(await owner.reactions(chat, sent)).toEqual([
        `${nameOf(bob)} 👍`,
        `${nameOf(owner)} 🎉`,
      ]);
      // Neither unread nor pushed: nobody wrote anything.
      expect((await owner.list())[0].unreadCount).toBe(0);

      const path = `/${chat.id}/messages/${sent.id}/reaction`;
      const carol = await person();
      await add(owner, chat, carol);
      expect(
        code(
          await carol
            .put(path, await carol.reaction(chat, sent, '👀'))
            .expect(404),
        ),
      ).toBe('MESSAGE_NOT_FOUND');
      // Under a key from before she joined: as with a message.
      expect(code(await bob.put(path, stale).expect(409))).toBe(
        'GROUP_CHAT_STALE',
      );
      await bob.delete(path).expect(200);
      await bob.delete(path).expect(200);
      expect(await owner.reactions(chat, sent)).toEqual([
        `${nameOf(owner)} 🎉`,
      ]);
      // Who reacted and left is still named.
      await bob.react(chat, sent, '👍');
      await bob
        .post(`/${chat.id}/departures`, await bob.departure(chat, bob.device))
        .expect(204);
      expect(
        (await owner.page(chat, `?limit=50`)).people.map((p) => p.url),
      ).toContain(bob.device.actor);
      await (
        await person()
      )
        .get(`/${chat.id}/messages/${sent.id}/reactions`)
        .expect(404);
    });

    it('takes each file once, and hands it to those who see its message', async () => {
      const { owner, others, chat } = await groupOf(2);
      const [bob] = others;
      const file = await owner.upload(chat, photo);
      // Its uploader's alone until a message has it.
      await owner.get(`/${chat.id}/attachments/${file.id}`).expect(200);
      expect(
        code(await bob.get(`/${chat.id}/attachments/${file.id}`).expect(404)),
      ).toBe('ATTACHMENT_NOT_FOUND');
      const take = async (who: GroupDevice) =>
        who.post(
          `/${chat.id}/messages`,
          await who.sealed(chat, await who.sendKey(chat), 'Ось', [file]),
        );
      expect(code(await take(bob))).toBe('ATTACHMENT_INVALID');
      const sent = await owner.send(chat, 'Ось', [file]);
      expect(sent.attachments).toEqual([
        { id: file.id, ref: file.id, size: expect.any(Number) },
      ]);
      expect(code(await take(owner))).toBe('ATTACHMENT_INVALID');
      expect((await bob.page(chat)).items[0].attachments).toEqual(
        sent.attachments,
      );
      const { body } = await t
        .http()
        .get(await linkOf(bob, chat, file.id))
        .buffer(true)
        .expect(200);
      expect(body.length).toBe(sent.attachments[0].size);

      const carol = await person();
      expect(code(await carol.uploadBytes(chat, photo).expect(404))).toBe(
        'GROUP_CHAT_UNAVAILABLE',
      );
      await add(owner, chat, carol);
      await carol.get(`/${chat.id}/attachments/${file.id}`).expect(404);
      expect(code(await bob.uploadBytes(chat, photo).expect(422))).toBe(
        'ATTACHMENT_INVALID',
      );
    });

    it('leaves no file behind: of what expired, was never sent, or a group that is gone', async () => {
      const { owner, others, chat } = await groupOf(2);
      const [bob] = others;
      const cleanup = t.app.get(GroupMessagesCleanup);
      const expired = await owner.upload(chat, photo);
      const kept = await bob.upload(chat, photo);
      const unsent = await bob.upload(chat, photo);
      const old = await owner.send(chat, 'Старе', [expired]);
      await bob.send(chat, 'Нове', [kept]);
      const links = await Promise.all([
        linkOf(owner, chat, expired.id),
        linkOf(owner, chat, kept.id),
        linkOf(bob, chat, unsent.id),
      ]);
      const answers = async () =>
        Promise.all(
          links.map(async (link) => (await t.http().get(link)).status),
        );
      await cleanup.run();
      expect(await answers()).toEqual([200, 200, 200]);
      await db().query(
        'UPDATE group_chat_messages SET expires_at = now() WHERE id = $1',
        [old.id],
      );
      await db().query(
        `UPDATE group_chat_attachments SET created_at = created_at - interval '25 hours' WHERE id = $1`,
        [unsent.id],
      );
      await cleanup.run();
      expect(await answers()).toEqual([404, 200, 404]);

      await owner.delete(`/${chat.id}`).expect(204);
      expect(await answers()).toEqual([404, 404, 404]);
      const [{ left }] = await db().query(
        'SELECT count(*)::int AS left FROM group_chat_attachments WHERE id = ANY($1)',
        [[expired.id, kept.id, unsent.id]],
      );
      expect(left).toBe(0);
    });

    it('tries again to delete a file its storage did not', async () => {
      const { owner, chat } = await groupOf(1);
      const file = await owner.upload(chat, photo);
      const sent = await owner.send(chat, 'Ось', [file]);
      const link = await linkOf(owner, chat, file.id);
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      const failing = vi
        .spyOn(t.app.get(OpaqueFiles), 'delete')
        .mockRejectedValueOnce(new Error('storage is away'));
      await owner.delete(`/${chat.id}/messages/${sent.id}`).expect(204);
      expect(failing).toHaveBeenCalled();
      expect(logged).toHaveBeenCalledOnce();
      failing.mockRestore();
      logged.mockRestore();
      // Nobody gets a link to it meanwhile, not even its sender.
      await owner.get(`/${chat.id}/attachments/${file.id}`).expect(404);
      await t.http().get(link).expect(200);
      await t.app.get(GroupMessagesCleanup).run();
      await t.http().get(link).expect(404);
    });
  });

  it('counts and pushes an invitation, only while it waits', async () => {
    const [owner, bob, carol] = await Promise.all([
      person(),
      person(),
      person(),
    ]);
    const chat = await owner.create();
    const count = async (who: GroupDevice) =>
      (
        await t
          .http()
          .get('/api/v1/conversations/unread-count')
          .set(who.device.person.auth)
          .expect(200)
      ).body;
    await t
      .http()
      .put(`/api/v1/blocks/${nameOf(owner)}`)
      .set(carol.device.person.auth)
      .expect((res) => expect(res.status).toBeLessThan(300));

    const heard: GroupChatNotice[] = [];
    const listen = (notice: GroupChatNotice) => heard.push(notice);
    t.app.get(EventEmitter2).on(GROUP_CHAT_TOLD, listen);
    await owner.invite(chat, bob.device);
    await owner.invite(chat, carol.device);
    t.app.get(EventEmitter2).off(GROUP_CHAT_TOLD, listen);
    const invitations = heard.filter((notice) => notice.what === 'invited');
    expect(invitations).toHaveLength(1);
    const [invited] = invitations;
    expect(invited).toMatchObject({ chatId: chat.id });
    // Carol blocked the owner: nothing tells her, not even that there is a chat.
    const [{ id: carolId }] = await db().query(
      'SELECT id FROM actors WHERE uri = $1',
      [carol.device.actor],
    );
    expect(heard.flatMap((notice) => notice.actorIds)).not.toContain(carolId);
    expect(await count(bob)).toEqual({
      messages: 0,
      requests: 0,
      invitations: 1,
    });
    expect(await count(carol)).toEqual({ messages: 0, requests: 0 });

    const [target] = invited.push;
    expect(invited.actorIds).toEqual([target.actorId]);
    expect(invited.push).toHaveLength(1);
    const [user] = await db().query(
      'SELECT id FROM users WHERE actor_id = $1',
      [target.actorId],
    );
    const wanted = () =>
      t.app.get(PushSubscriptionsService)['groupWanted'](user.id, {
        chatId: chat.id,
        messageId: null,
        preferenceId: target.preferenceId,
      });
    expect(await wanted()).toBe(true);
    await bob.join(chat);
    expect(await wanted()).toBe(false);
    expect(await count(bob)).toEqual({ messages: 0, requests: 0 });
  });

  it('marks many people’s keys as accepted at once', async () => {
    const { owner, others, chat } = await groupOf(3);
    const items = others.map(({ device }) => ({
      actor: device.actor,
      keyVersion: 1,
      mark: randomBytes(32).toString('base64url'),
    }));
    const trust = `/${chat.id}/trust`;
    await owner.put(trust, { items }).expect(204);
    const stranger = await person();
    for (const change of [
      { actor: stranger.device.actor },
      { keyVersion: 2 },
    ]) {
      const refused = await owner.put(trust, {
        items: [{ ...items[0], ...change }],
      });
      expect(code(refused)).toBe('E2EE_NOT_AVAILABLE');
    }
    const { body } = await owner
      .post(`/${chat.id}/records`, {
        of: items.map(({ actor, keyVersion }) => ({ actor, keyVersion })),
      })
      .expect(200);
    expect(
      body.items.map(
        (item: { marks: { mark: string }[] }) => item.marks[0].mark,
      ),
    ).toEqual(items.map((item) => item.mark));
  });

  it('is open to the signed-in only', async () => {
    await t.http().get(GROUPS).expect(401);
  });
});
