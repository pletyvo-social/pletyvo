import { ConfigService } from '@nestjs/config';
import type { Response } from 'supertest';
import type { Env } from '../../src/config/env.schema.js';
import type { registerUser, TestApp } from './app.js';
import type { RemoteServer } from './remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

/** The remote server's actor as people here write it: `@remote@127.0.0.1:{port}`. */
export const remoteHandle = (remote: RemoteServer) =>
  `@remote@${new URL(remote.origin).host}`;

/** The ActivityPub id of a local person. */
export const actorUri = (t: TestApp, person: Person) =>
  `${config(t).get('INSTANCE_URL', { infer: true })}/users/${person.account.username}`;

/**
 * POSTs `activity`, signed by the remote server's actor (or the one whose
 * key `keyId` is), to `path` (an inbox of the app), as that server would.
 * The status the app answers.
 */
export async function deliver(
  t: TestApp,
  remote: RemoteServer,
  path: string,
  activity: object,
  keyId?: string,
): Promise<number> {
  const env = config(t);
  const { headers, body } = await remote.sign(
    `${env.get('INSTANCE_URL', { infer: true })}${path}`,
    activity,
    undefined,
    keyId,
  );
  const res = await t
    .http()
    .post(path)
    .set(headers)
    .set('Host', env.get('INSTANCE_DOMAIN', { infer: true }))
    .send(body);
  return res.status;
}

/**
 * GETs `path` (an ActivityPub document of the app) as the remote server
 * does what isn't for everyone: signed by its actor, or the one whose key
 * `keyId` is (authorized fetch).
 */
export async function signedGet(
  t: TestApp,
  remote: RemoteServer,
  path: string,
  keyId?: string,
): Promise<Response> {
  const env = config(t);
  const headers = await remote.signGet(
    `${env.get('INSTANCE_URL', { infer: true })}${path}`,
    keyId,
  );
  return t
    .http()
    .get(path)
    .set(headers)
    .set('Host', env.get('INSTANCE_DOMAIN', { infer: true }))
    .set('Accept', 'application/activity+json');
}

/** An activity of `type` by the remote server's actor, with a fresh id. */
export const remoteActivity = (
  remote: RemoteServer,
  type: string,
  object: unknown,
) => ({
  '@context': 'https://www.w3.org/ns/activitystreams',
  id: `${remote.origin}/${type.toLowerCase()}s/${Math.random()}`,
  type,
  actor: remote.actorId,
  object,
});

/**
 * Waits until `check` holds, for up to 10 s in all: the deadline also covers
 * a check that is still running or never settles.
 */
export async function until(check: () => Promise<boolean>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), 10_000);
  });
  const poll = async () => {
    while (!(await check())) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  try {
    await Promise.race([poll(), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Makes `person` and the remote server's actor friends the way it happens
 * between two servers: the person asks through the friends API, the remote
 * accepts their Follow and follows back, and the app's Accept of that
 * reaches the remote's inbox. The ids of the person's Follow
 * (`follow`) and of the remote's (`back`).
 */
export async function befriendRemote(
  t: TestApp,
  person: Person,
  remote: RemoteServer,
): Promise<{ follow: string; back: string }> {
  const actor = actorUri(t, person);
  const inbox = `/users/${person.account.username}/inbox`;
  await t
    .http()
    .post('/api/v1/friends/requests')
    .set(person.auth)
    .send({ address: remoteHandle(remote) })
    .expect(200);
  const follow = await remote.waitFor(
    (activity) => activity.type === 'Follow' && activity.actor === actor,
  );
  const followId = follow.id as string;
  const accepted = await deliver(
    t,
    remote,
    inbox,
    remoteActivity(remote, 'Accept', {
      id: followId,
      type: 'Follow',
      actor,
      object: remote.actorId,
    }),
  );
  const back = remoteActivity(remote, 'Follow', actor);
  const followed = await deliver(t, remote, inbox, back);
  if (accepted !== 202 || followed !== 202)
    throw new Error('The app refused the remote’s answer');
  await until(async () => {
    const res = await t
      .http()
      .get('/api/v1/friends')
      .set(person.auth)
      .expect(200);
    return (res.body.items as { actor: { handle: string } }[]).some(
      (item) => item.actor.handle === remoteHandle(remote),
    );
  });
  // The app answers the remote's follow-back with an Accept, handed off
  // after the friend shows. Wait for it, so no caller finds it in flight
  // when it holds or fails the next send.
  await remote.waitFor(
    (activity) =>
      activity.type === 'Accept' &&
      (activity.object as { id?: string } | undefined)?.id === back.id,
  );
  return { follow: followId, back: back.id };
}

function config(t: TestApp): ConfigService<Env, true> {
  return t.app.get(ConfigService);
}

/**
 * A request of the API between Pletyvo servers (`path` under the app's
 * root), signed by the remote server's actor (or the one whose key `keyId`
 * is) as Pletyvo signs them: a GET, or a POST, PUT or DELETE with a JSON
 * body (RFC 9421, its digest covered).
 */
export async function signedApi(
  t: TestApp,
  remote: RemoteServer,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: object,
  keyId?: string,
): Promise<Response> {
  const env = config(t);
  const url = `${env.get('INSTANCE_URL', { infer: true })}${path}`;
  const host = env.get('INSTANCE_DOMAIN', { infer: true });
  if (method === 'GET') {
    // As signed: its Accept is one of the headers the signature covers.
    const headers = await remote.signGet(url, keyId);
    return t.http().get(path).set(headers).set('Host', host);
  }
  const signed = await remote.signSend(url, method, body, keyId);
  const req = t
    .http()
    [method.toLowerCase() as 'post' | 'put' | 'patch' | 'delete'](path)
    .set(signed.headers)
    .set('Host', host);
  return signed.body === undefined ? req : req.send(signed.body);
}

/**
 * How many calls of a spy have ended: `settledResults` lists one that is
 * still running too, as `incomplete`.
 */
export const settled = (spy: {
  mock: { settledResults: { type: string }[] };
}): number =>
  spy.mock.settledResults.filter(({ type }) => type !== 'incomplete').length;
