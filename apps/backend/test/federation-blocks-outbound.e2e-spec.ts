import { ActorsService } from '../src/actors/actors.service.js';
import { newId } from '../src/common/ids.js';
import { FederationBlocks } from '../src/federation-blocks/federation-blocks.service.js';
import { HandOff } from '../src/federation/hand-offs.js';
import type { User } from '../src/users/user.entity.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  befriendRemote,
  remoteHandle,
  until,
} from './support/remote-friends.js';
import { type Received, RemoteServer } from './support/remote-server.js';

/** What this server sends, fetches and looks up while a server is blocked. */
describe('Reaching blocked servers (e2e)', () => {
  let t: TestApp;
  let remote: RemoteServer;
  let blocks: FederationBlocks;
  const admin = { id: newId(), actorId: newId() } as User;

  beforeAll(async () => {
    t = await createTestApp();
    remote = await RemoteServer.start();
    blocks = t.app.get(FederationBlocks);
  });

  afterAll(async () => {
    await t.app.close();
    await remote.stop();
  });

  afterEach(() => vi.restoreAllMocks());

  const remoteHost = () => new URL(remote.origin).hostname;

  const createOf = (words: string) => (activity: Received) =>
    activity.type === 'Create' &&
    String(
      (activity.object as { content?: string } | undefined)?.content,
    ).includes(words);

  it('sends a friend nothing while their server is blocked', async () => {
    const person = await registerUser(t);
    await befriendRemote(t, person, remote);
    const post = (content: string) =>
      t
        .http()
        .post('/api/v1/walls/me/posts')
        .set(person.auth)
        .send({ content })
        .expect(201);

    await blocks.block(admin, remoteHost());
    const sends = vi.spyOn(HandOff.prototype, 'send');
    await post('while blocked');
    // Its hand-off ran, and sent it nowhere.
    await until(async () => sends.mock.calls.length > 0);
    await Promise.all(sends.mock.results.map((result) => result.value));

    await blocks.unblock(admin, remoteHost());
    await post('once unblocked');
    await remote.waitFor(createOf('once unblocked'));
    expect(
      remote.posts.map((p) => p.activity).some(createOf('while blocked')),
    ).toBe(false);
  });

  it('looks nobody up on a blocked server, and says why', async () => {
    const person = await registerUser(t);
    await blocks.block(admin, remoteHost());
    const fetchesBefore = remote.gets.length;
    for (const path of [
      `/api/v1/search/address?address=${encodeURIComponent(remoteHandle(remote))}`,
      `/api/v1/friends/lookup?address=${encodeURIComponent(remoteHandle(remote))}`,
    ]) {
      const res = await t
        .http()
        .get(path)
        .set(person.auth)
        .set('Accept-Language', 'en')
        .expect(403);
      expect(res.body.errorCode).toBe('FEDERATION_DOMAIN_BLOCKED');
      expect(res.body.message).toBe(
        "This server's administrators have blocked that server.",
      );
    }
    expect(remote.gets.length).toBe(fetchesBefore);
    await blocks.unblock(admin, remoteHost());
  });

  it('gives nobody known here who lives on a blocked server under another address', async () => {
    const person = await registerUser(t);
    const uri = 'https://blocked-alias.example/users/olga';
    await t.app.get(ActorsService).upsertRemote({
      type: 'person',
      uri,
      username: 'olga',
      domain: 'alias.example',
      inboxUrl: `${uri}/inbox`,
      sharedInboxUrl: null,
      displayName: null,
      summary: null,
      iconUrl: null,
      imageUrl: null,
      publicKeyPem: null,
    });
    await blocks.block(admin, 'blocked-alias.example');
    try {
      // alias.example doesn't answer: what is stored of her would be used.
      const res = await t
        .http()
        .get(
          `/api/v1/friends/lookup?address=${encodeURIComponent('@olga@alias.example')}`,
        )
        .set(person.auth)
        .expect(403);
      expect(res.body.errorCode).toBe('FEDERATION_DOMAIN_BLOCKED');
    } finally {
      await blocks.unblock(admin, 'blocked-alias.example');
    }
  });

  it('blocks someone known here from messaging, while their server is blocked', async () => {
    const person = await registerUser(t);
    const uri = 'https://blocked-messages.example/users/olga';
    await t.app.get(ActorsService).upsertRemote({
      type: 'person',
      uri,
      username: 'olga',
      domain: 'blocked-messages.example',
      inboxUrl: `${uri}/inbox`,
      sharedInboxUrl: null,
      displayName: null,
      summary: null,
      iconUrl: null,
      imageUrl: null,
      publicKeyPem: null,
    });
    await blocks.block(admin, 'blocked-messages.example');
    try {
      const handle = encodeURIComponent('@olga@blocked-messages.example');
      await t
        .http()
        .put(`/api/v1/blocks/${handle}`)
        .set(person.auth)
        .expect(204);
      // Nobody known: nothing to block, and nothing is asked of the server.
      const res = await t
        .http()
        .put(
          `/api/v1/blocks/${encodeURIComponent('@ivan@blocked-messages.example')}`,
        )
        .set(person.auth)
        .expect(403);
      expect(res.body.errorCode).toBe('FEDERATION_DOMAIN_BLOCKED');
    } finally {
      await blocks.unblock(admin, 'blocked-messages.example');
    }
    const list = await t
      .http()
      .get('/api/v1/blocks')
      .set(person.auth)
      .expect(200);
    expect(JSON.stringify(list.body)).toContain('olga');
  });

  it('invites nobody on a blocked server to a group, and says why', async () => {
    const owner = await registerUser(t);
    const slug = `blocked_${process.pid}_${Date.now()}`;
    await t
      .http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: 'Кіноклуб', joinPolicy: 'invite' })
      .expect(201);
    await blocks.block(admin, remoteHost());
    try {
      const res = await t
        .http()
        .post(`/api/v1/groups/${slug}/invitations`)
        .set(owner.auth)
        .send({ handle: remoteHandle(remote) })
        .expect(403);
      expect(res.body.errorCode).toBe('FEDERATION_DOMAIN_BLOCKED');
    } finally {
      await blocks.unblock(admin, remoteHost());
    }
  });

  it('fetches nothing from a blocked server, whoever asks', async () => {
    await blocks.block(admin, remoteHost());
    const error = await fetch(`${remote.origin}/actor`).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(TypeError);
    await blocks.unblock(admin, remoteHost());
    expect((await fetch(`${remote.origin}/actor`)).ok).toBe(true);
  });
});
