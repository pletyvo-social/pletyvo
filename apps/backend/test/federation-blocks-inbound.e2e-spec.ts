import { ConfigService } from '@nestjs/config';
import type { Env } from '../src/config/env.schema.js';
import { newId } from '../src/common/ids.js';
import { FederationBlocks } from '../src/federation-blocks/federation-blocks.service.js';
import type { User } from '../src/users/user.entity.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { RemoteServer } from './support/remote-server.js';

const AP = 'application/activity+json';

/** Requests another server signs, while that server is blocked and after. */
describe('Blocked servers reaching this one (e2e)', () => {
  let t: TestApp;
  let remote: RemoteServer;
  let base: string;
  let domain: string;
  let username: string;
  let blocks: FederationBlocks;
  const admin = { id: newId(), actorId: newId() } as User;

  beforeAll(async () => {
    t = await createTestApp();
    remote = await RemoteServer.start();
    const config: ConfigService<Env, true> = t.app.get(ConfigService);
    base = config.get('INSTANCE_URL', { infer: true });
    domain = config.get('INSTANCE_DOMAIN', { infer: true });
    blocks = t.app.get(FederationBlocks);
    username = (await registerUser(t)).account.username;
  });

  afterAll(async () => {
    await t.app.close();
    await remote.stop();
  });

  /** The remote server's own host: 127.0.0.1, its port aside. */
  const remoteHost = () => new URL(remote.origin).hostname;

  const follow = () => ({
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${remote.origin}/follows/${Math.random()}`,
    type: 'Follow',
    actor: remote.actorId,
    object: `${base}/users/${username}`,
  });

  const deliver = async () => {
    const path = `/users/${username}/inbox`;
    const { headers, body } = await remote.sign(`${base}${path}`, follow());
    return t.http().post(path).set(headers).set('Host', domain).send(body);
  };

  it('refuses a signed inbox delivery before fetching the key that signed it', async () => {
    await blocks.block(admin, remoteHost());
    const keyFetchesBefore = remote.gets.length;
    const res = await deliver();
    expect(res.status).toBe(403);
    expect(res.text).toBe('');
    expect(remote.gets.length).toBe(keyFetchesBefore);

    await blocks.unblock(admin, remoteHost());
    expect((await deliver()).status).toBe(202);
  });

  it('refuses a signed GET, and answers the same GET unsigned', async () => {
    await blocks.block(admin, remoteHost());
    const path = `/users/${username}`;
    const headers = await remote.signGet(`${base}${path}`);
    await t.http().get(path).set(headers).set('Host', domain).expect(403);
    await t.http().get(path).set('Host', domain).set('Accept', AP).expect(200);
    await blocks.unblock(admin, remoteHost());
  });

  it('refuses a request naming more keys than any signer uses, checking none of them', async () => {
    const check = vi.spyOn(blocks, 'isBlocked');
    const keyIds = Array.from(
      { length: 9 },
      (_, i) => `sig${i}=();keyid="https://h${i}.example/k"`,
    ).join(', ');
    const res = await t
      .http()
      .post(`/users/${username}/inbox`)
      .set('Host', domain)
      .set('Signature-Input', keyIds)
      .set('Content-Type', 'application/activity+json')
      .send(follow());
    expect(res.status).toBe(400);
    expect(res.text).toBe('');
    expect(check).not.toHaveBeenCalled();
    check.mockRestore();
  });

  it('refuses a signed request of the API between Pletyvo servers', async () => {
    await blocks.block(admin, remoteHost());
    const path = '/group-members-api/groups/kino/join';
    const signed = await remote.signSend(`${base}${path}`, 'POST', {});
    const res = await t
      .http()
      .post(path)
      .set(signed.headers)
      .set('Host', domain)
      .send(signed.body);
    expect(res.status).toBe(403);
    expect(res.text).toBe('');

    await blocks.unblock(admin, remoteHost());
    const again = await remote.signSend(`${base}${path}`, 'POST', {});
    const allowed = await t
      .http()
      .post(path)
      .set(again.headers)
      .set('Host', domain)
      .send(again.body);
    expect(allowed.status).not.toBe(403);
  });
});
