import { randomBytes, randomUUID } from 'node:crypto';
import {
  accountRecordToJson,
  type AttachmentRef,
  buildAccountRecord,
  deriveAccountKeys,
  encryptFile,
  generateFileKey,
  generateRootSecret,
  toBase64Url,
} from '@pletyvo/e2ee';
import { DataSource } from 'typeorm';
import { GroupRoster } from '../src/group-chats/group-roster.service.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { Device, type Person } from './support/e2ee-device.js';
import { type ChatJson, GroupDevice } from './support/group-device.js';
import {
  befriendRemote,
  remoteHandle,
  signedApi,
  until,
} from './support/remote-friends.js';
import {
  GROUPS_API,
  type GroupNoticeJson,
  groupNoticeOf,
  groupNotices,
  RemoteGroupDevice,
} from './support/remote-group-device.js';
import { RemotePletyvo } from './support/remote-pletyvo.js';
import { RemoteServer } from './support/remote-server.js';

/** The server of a group chat's owner, and people of other servers in it. */
describe('Group chats with people of other servers, on the owner’s (e2e)', () => {
  let t: TestApp;
  const servers: RemoteServer[] = [];
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await Promise.all(servers.map((server) => server.stop()));
    await t.app.close();
  });

  const db = () => t.app.get(DataSource);
  const code = (response: { body: { errorCode?: string } }) =>
    response.body.errorCode;

  async function person(): Promise<GroupDevice> {
    return new GroupDevice(t, await Device.setUp(t, await registerUser(t)));
  }
  /** Someone on a Pletyvo server of their own. */
  async function elsewhere(
    speaks: { groupChats?: boolean } | null = {},
  ): Promise<RemoteGroupDevice> {
    const server = await RemoteServer.start();
    servers.push(server);
    if (speaks) server.speaksPletyvo(speaks);
    return new RemoteGroupDevice(t, new RemotePletyvo(server));
  }

  /** Their profile is for people signed in here only. */
  const hide = (who: Person) =>
    t
      .http()
      .patch('/api/v1/profiles/me/settings')
      .set(who.auth)
      .send({ profileVisibility: 'signed_in' })
      .expect(200);

  /** The owner's device reads the person's keys, then signs for them. */
  async function invite(
    owner: GroupDevice,
    chat: ChatJson,
    who: RemoteGroupDevice,
  ) {
    await t
      .http()
      .get(`/api/v1/e2ee/keys/${remoteHandle(who.pletyvo.server)}`)
      .set(owner.device.person.auth)
      .expect(200);
    return owner.post(
      `/${chat.id}/invitations`,
      await owner.invitation(chat, who.device),
    );
  }
  async function add(
    owner: GroupDevice,
    chat: ChatJson,
    who: RemoteGroupDevice,
  ) {
    expect((await invite(owner, chat, who)).status).toBe(204);
    await who.join(chat);
  }

  /** The first notice after `from` that fits, once it has come. */
  async function told(
    server: RemoteServer,
    fits: (notice: GroupNoticeJson) => boolean,
  ): Promise<GroupNoticeJson> {
    await until(async () => groupNotices(server).some(fits));
    return groupNotices(server).find(fits)!;
  }

  it('invites someone by their address, tells their server, and lets them in', async () => {
    const [alice, bob] = await Promise.all([person(), elsewhere()]);
    const chat = await alice.create('Вʼязальниці');
    const { server } = bob.pletyvo;
    expect((await invite(alice, chat, bob)).status).toBe(204);

    const invited = await told(server, ({ what }) => what === 'invited');
    expect(invited).toMatchObject({
      v: 1,
      chatId: chat.id,
      groupId: chat.groupId,
      sender: alice.device.actor,
      people: [
        {
          member: server.actorId,
          now: { state: 'invited', unreadCount: 0, lastMessageId: null },
        },
      ],
    });
    // Said by the owner, for that person alone.
    const post = server.posts.at(-1)!;
    expect(post.activity).toMatchObject({
      type: 'Update',
      actor: alice.device.actor,
      to: server.actorId,
    });
    expect(post.signedBy).toBe(`${alice.device.actor}#main-key`);

    // Every answer says when it was read: later than what was told before.
    const listed = await bob.get('').expect(200);
    expect(listed.body.at > invited.at).toBe(true);
    const [waiting] = await bob.list();
    expect(waiting).toMatchObject({ id: chat.id, state: 'invited' });
    expect(waiting.owner.url).toBe(alice.device.actor);
    expect(await bob.invitedTo(waiting)).toBe('Вʼязальниці');
    await bob.get(`/${chat.id}/messages`).expect(404);

    expect(await bob.join(chat)).toMatchObject({ state: 'member', roster: 2 });
    await bob.send(chat, 'Привіт з іншого сервера!');
    await alice.send(chat, 'Вітаю!');
    const lines = [
      '(actor joined)',
      'actor: Привіт з іншого сервера!',
      `${alice.device.person.account.username}: Вітаю!`,
    ];
    expect((await alice.read(chat)).slice(1)).toEqual(lines);
    expect(await bob.read(chat)).toEqual(lines);
    const { members } = await alice.details(chat.id);
    expect(members.map((one) => one.actor.handle)).toContain(
      remoteHandle(server),
    );
  });

  it('tells their server of each message, and where they stand', async () => {
    const [alice, bob] = await Promise.all([person(), elsewhere()]);
    const chat = await alice.create();
    await add(alice, chat, bob);
    const { server } = bob.pletyvo;
    const about = (messageId: string) => (notice: GroupNoticeJson) =>
      notice.messageId === messageId;

    const first = await alice.send(chat, 'Раз');
    const notice = await told(server, about(first.id));
    expect(notice).toMatchObject({
      what: 'message',
      sender: alice.device.actor,
      people: [
        {
          member: server.actorId,
          now: {
            state: 'member',
            muted: false,
            unreadCount: 1,
            memberCount: 2,
            lastMessageId: first.id,
          },
        },
      ],
    });
    // Nothing in it but ids and numbers.
    expect(JSON.stringify(notice)).not.toContain(first.ciphertext);

    // What only they changed is answered, not told: later than what was told.
    const read = await bob
      .post(`/${chat.id}/read`, { upTo: first.id })
      .expect(200);
    expect(read.body.now.unreadCount).toBe(0);
    expect(read.body.at > notice.at).toBe(true);
    const muted = await bob
      .put(`/${chat.id}/notifications`, { muted: true })
      .expect(200);
    expect(muted.body.now.muted).toBe(true);
    const second = await alice.send(chat, 'Два');
    const quiet = await told(server, about(second.id));
    expect(quiet.people[0].now).toMatchObject({ muted: true, unreadCount: 1 });

    await alice.delete(`/${chat.id}/messages/${second.id}`).expect(204);
    await told(
      server,
      (one) => one.what === 'deleted' && about(second.id)(one),
    );
    await alice.react(chat, first, '👍');
    await told(server, (one) => one.what === 'reacted' && about(first.id)(one));
    expect(await bob.reactions(chat, first)).toEqual([
      `${alice.device.person.account.username} 👍`,
    ]);
    const mine = await bob.send(chat, 'Моє');
    await bob.react(chat, first, '❤️');
    expect((await alice.reactions(chat, first)).sort()).toEqual(
      [`${alice.device.person.account.username} 👍`, 'actor ❤️'].sort(),
    );
    await bob.delete(`/${chat.id}/messages/${first.id}/reaction`).expect(200);
    await bob.delete(`/${chat.id}/messages/${first.id}`).expect(404);
    await bob.delete(`/${chat.id}/messages/${mine.id}`).expect(204);
  });

  it('answers only who signed, and only what is theirs', async () => {
    const [alice, bob, outsider] = await Promise.all([
      person(),
      elsewhere(),
      elsewhere(),
    ]);
    const chat = await alice.create();
    await add(alice, chat, bob);
    const unsigned = await t.http().get(GROUPS_API);
    expect([unsigned.status, code(unsigned)]).toEqual([
      401,
      'SIGNATURE_REQUIRED',
    ]);
    // Someone signed in here uses the API for people here.
    await t.http().get(GROUPS_API).set(alice.device.person.auth).expect(401);

    expect(await outsider.list()).toEqual([]);
    for (const answer of await Promise.all([
      outsider.get(`/${chat.id}`),
      outsider.get(`/${chat.id}/messages`),
      outsider.get(`/${chat.id}/keys`),
      outsider.get(`/${chat.id}/profile`),
      outsider.post(`/${chat.id}/join`),
      outsider.post(`/${chat.id}/records`, { of: [] }),
      outsider.put(`/${chat.id}/notifications`, { muted: true }),
    ]))
      expect([answer.status, code(answer)]).toEqual([
        404,
        'GROUP_CHAT_UNAVAILABLE',
      ]);
    // What only an owner does, and no owner is of another server.
    await bob.delete(`/${chat.id}`).expect(404);
    await bob.post('', {}).expect(404);
    await bob.post(`/${chat.id}/invitations`, {}).expect(404);
  });

  it('says why someone of another server can’t be invited', async () => {
    const [alice, older, silent, bob] = await Promise.all([
      person(),
      elsewhere({ groupChats: false }),
      elsewhere(null),
      elsewhere(),
    ]);
    const chat = await alice.create();
    const old = await invite(alice, chat, older);
    expect([old.status, code(old)]).toEqual([
      409,
      'GROUP_CHAT_SERVER_UNSUPPORTED',
    ]);
    silent.pletyvo.server.serve('/.well-known/nodeinfo', 503);
    const down = await invite(alice, chat, silent);
    expect([down.status, code(down)]).toEqual([502, 'SERVER_UNREACHABLE']);

    // The owner shows their profile to nobody outside their server.
    const invitation = await alice.invitation(chat, bob.device);
    await invite(alice, chat, older);
    await t
      .http()
      .get(`/api/v1/e2ee/keys/${remoteHandle(bob.pletyvo.server)}`)
      .set(alice.device.person.auth)
      .expect(200);
    await hide(alice.device.person);
    const hidden = await alice.post(`/${chat.id}/invitations`, invitation);
    expect(code(hidden)).toBe('MESSAGES_PROFILE_NOT_FEDERATED');
    expect((await alice.details(chat.id)).members).toHaveLength(1);
  });

  it('is over for who leaves, declines or is removed, and for all when it is deleted', async () => {
    const [alice, bob, carol, dan] = await Promise.all([
      person(),
      elsewhere(),
      elsewhere(),
      elsewhere(),
    ]);
    const chat = await alice.create();
    await add(alice, chat, bob);
    await add(alice, chat, carol);
    await invite(alice, chat, dan);
    const gone = (one: GroupNoticeJson) => one.people[0].now === null;

    // Their own word alone: nobody else is named there.
    const { proof } = await bob.departure(chat, bob.device);
    await bob.post(`/${chat.id}/departures`, { proof: null }).expect(409);
    await bob.post(`/${chat.id}/departures`, { proof }).expect(204);
    await told(bob.pletyvo.server, gone);
    await dan.post(`/${chat.id}/departures`, { proof: null }).expect(204);
    await told(dan.pletyvo.server, gone);

    await carol.send(chat, 'Без Боба');
    expect((await alice.read(chat)).slice(-2)).toEqual([
      '(actor left)',
      'actor: Без Боба',
    ]);
    await alice
      .post(`/${chat.id}/departures`, await alice.departure(chat, carol.device))
      .expect(204);
    await told(carol.pletyvo.server, gone);
    await carol.get(`/${chat.id}`).expect(404);

    const other = await alice.create();
    await add(alice, other, carol);
    await alice.delete(`/${other.id}`).expect(204);
    await told(
      carol.pletyvo.server,
      (one) => gone(one) && one.chatId === other.id,
    );
  });

  it('takes who starts over with new keys out, once their server says so', async () => {
    const [alice, bob] = await Promise.all([person(), elsewhere()]);
    const chat = await alice.create();
    await add(alice, chat, bob);
    const { pletyvo } = bob;
    const put = (record: object) =>
      signedApi(t, pletyvo.server, 'PUT', '/group-chats-api/record', record);
    pletyvo.reset();
    const other = new RemotePletyvo(servers[0]);
    // Another person's record is not theirs to replace.
    expect((await put(accountRecordToJson(other.record))).status).toBe(400);
    // Not done, so not said to be: their server says it again.
    const settle = vi
      .spyOn(t.app.get(GroupRoster), 'settle')
      .mockRejectedValueOnce(new Error('the database is away'));
    expect((await put(accountRecordToJson(pletyvo.record))).status).toBe(500);
    settle.mockRestore();
    expect((await put(accountRecordToJson(pletyvo.record))).status).toBe(204);

    expect((await alice.read(chat)).at(-1)).toBe('(actor new_keys)');
    await bob.get(`/${chat.id}`).expect(404);
    expect((await invite(alice, chat, bob)).status).toBe(204);
    expect((await bob.join(chat)).state).toBe('member');
  });

  it('takes their files from their server, and hands them those of others', async () => {
    const [alice, bob] = await Promise.all([person(), elsewhere()]);
    const chat = await alice.create();
    await add(alice, chat, bob);
    const { server } = bob.pletyvo;

    const key = generateFileKey();
    const bytes = randomBytes(5000);
    const encrypted = await encryptFile(key, bytes);
    const id = randomUUID();
    const askedBy: (string | null)[] = [];
    server.serveWith(`/e2ee/files/${id}`, (_url, signedBy) => {
      askedBy.push(signedBy);
      return encrypted;
    });
    const uploaded = await bob
      .post(`/${chat.id}/attachments`, { id, size: encrypted.length })
      .expect(201);
    expect(askedBy).toEqual([`${alice.device.actor}#main-key`]);
    const ref: AttachmentRef = {
      id: uploaded.body.ref as string,
      key: toBase64Url(key),
      name: 'photo.jpg',
      type: 'image/jpeg',
      size: bytes.length,
    };
    const sent = await bob.send(chat, 'Фото', [ref]);
    const link = await alice
      .get(`/${chat.id}/attachments/${sent.attachments[0].id}`)
      .expect(200);
    const got = await t.http().get(new URL(link.body.url).pathname).expect(200);
    expect(Buffer.compare(got.body as Buffer, Buffer.from(encrypted))).toBe(0);

    // Not what was promised: another size, or nothing there.
    for (const wrong of [
      { id, size: encrypted.length + 1 },
      { id: randomUUID(), size: encrypted.length },
    ])
      await bob.post(`/${chat.id}/attachments`, wrong).expect(422);

    const before = await alice.upload(chat, randomBytes(100));
    const hidden = `/${chat.id}/attachments/${before.id}`;
    await bob.get(hidden).expect(404);
    const message = await alice.send(chat, 'Моє', [before]);
    const path = `/${chat.id}/attachments/${message.attachments[0].id}`;
    expect((await bob.get(path).expect(200)).body).toEqual({
      size: message.attachments[0].size,
    });
    const content = await bob.get(`${path}/content`).expect(200);
    expect((content.body as Buffer).length).toBe(message.attachments[0].size);
  });

  it('sends one activity for all of a server’s people in the group', async () => {
    const [alice, bob] = await Promise.all([person(), elsewhere()]);
    const chat = await alice.create();
    await add(alice, chat, bob);
    const { server } = bob.pletyvo;
    // The neighbour on the same server, in the group too.
    await signedApi(
      t,
      server,
      'GET',
      GROUPS_API,
      undefined,
      server.neighbourKeyId,
    );
    await db().query(
      `INSERT INTO group_chat_members (chat_id, actor_id, state, key_version)
       SELECT $1, n.id, 'member', 1 FROM actors n WHERE n.uri = $2`,
      [chat.id, server.neighbourId],
    );
    const record = buildAccountRecord(
      deriveAccountKeys(generateRootSecret()),
      server.neighbourId,
      1,
    );
    await db().query(
      `INSERT INTO e2ee_accounts (actor_id, key_version, signing_key, encryption_key, signature, current)
       SELECT id, 1, $2, $3, $4, true FROM actors WHERE uri = $1`,
      [
        server.neighbourId,
        Buffer.from(record.signingKey),
        Buffer.from(record.encryptionKey),
        Buffer.from(record.signature),
      ],
    );
    await alice.put(`/${chat.id}/notifications`, { muted: true }).expect(204);
    const from = server.posts.length;
    const sent = await alice.send(chat, 'Усім');
    const notice = await told(server, (one) => one.messageId === sent.id);
    expect(notice.people.map((one) => one.member).sort()).toEqual(
      [server.actorId, server.neighbourId].sort(),
    );
    const about = server.posts
      .slice(from)
      .filter(({ activity }) => groupNoticeOf(activity)?.messageId === sent.id);
    expect(about.map((one) => one.path)).toEqual(['/inbox']);
  });

  it('counts a friend there as someone who may see a hidden owner', async () => {
    const owner = await registerUser(t);
    const alice = new GroupDevice(t, await Device.setUp(t, owner));
    const bob = await elsewhere();
    await befriendRemote(t, owner, bob.pletyvo.server);
    await hide(owner);
    const chat = await alice.create();
    expect((await invite(alice, chat, bob)).status).toBe(204);
    await told(bob.pletyvo.server, ({ what }) => what === 'invited');
  });
});
