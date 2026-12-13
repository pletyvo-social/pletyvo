import { Logger } from '@nestjs/common';
import { Outbox, OutboxRelay } from '@nestjs/outbox';
import type { Activity } from '@fedify/vocab';
import { DataSource } from 'typeorm';
import { FederatedPosts } from '../src/federation/federated-posts.service.js';
import { FederationDelivery } from '../src/federation/federation.delivery.js';
import { FederationService } from '../src/federation/federation.service.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  actorUri,
  befriendRemote,
  deliver,
  remoteActivity,
  remoteHandle,
  until,
} from './support/remote-friends.js';
import { type Received, RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

/** A try of a hand-off gets a second here, not 10: tests run out of it. */
const app = () =>
  createTestApp({ relay: { lease: '4s', publishTimeout: '1s' } });

/**
 * What other servers are sent goes through the outbox: recorded with the
 * change, handed to Fedify after the commit, and again after a failure or
 * a restart, in the order of each key.
 */
describe('Federation outbox (e2e)', () => {
  let t: TestApp;
  let remote: RemoteServer;

  beforeAll(async () => {
    t = await app();
    remote = await RemoteServer.start();
  });

  afterAll(async () => {
    await t.app.close();
    await remote.stop();
  });

  afterEach(() => vi.restoreAllMocks());

  /** The outbox's message of `topic` still to hand off, if any. */
  const waiting = async (topic: string) => {
    const [row] = await t.app
      .get(DataSource)
      .query<{ id: string; attempts: number }[]>(
        'SELECT id, attempts FROM nest_outbox.messages WHERE topic = $1',
        [topic],
      );
    return row;
  };

  /**
   * Every activity handed to Fedify from now on, in order: its type, its
   * id, and whether its hand-off failed, which the first `failing` do
   * (`calls`); and those that reached Fedify's queue, in the order they did
   * (`reached`). The first `holding` sends are held, under way, until
   * `release()`.
   */
  const handOffs = ({ failing = 0, holding = 0 } = {}) => {
    const federation = t.app.get(FederationService);
    const context = federation.context.bind(federation);
    const calls: { type: string; id: string; failed: boolean }[] = [];
    const reached: { type: string; id: string }[] = [];
    let left = failing;
    let held = holding;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(federation, 'context').mockImplementation(() => {
      const ctx = context();
      const send = ctx.sendActivity.bind(ctx) as (
        ...args: unknown[]
      ) => Promise<void>;
      ctx.sendActivity = (async (...args: unknown[]) => {
        const activity = args[2] as Activity;
        const call = {
          type: activity.constructor.name,
          id: activity.id!.href,
          failed: left > 0,
        };
        calls.push(call);
        if (call.failed) {
          left -= 1;
          throw new Error('Redis is down');
        }
        if (held > 0) {
          held -= 1;
          await released;
        }
        await send(...args);
        reached.push({ type: call.type, id: call.id });
      }) as typeof ctx.sendActivity;
      return ctx;
    });
    return { calls, reached, release };
  };

  /** The relay's warnings (each failed try) and errors, kept out of the output. */
  const quietFailures = () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    return vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  };

  it('records nothing for a change that rolls back', async () => {
    const person = await registerUser(t);
    const outbox = t.app.get(Outbox);
    const add = outbox.add.bind(outbox);
    let recorded: string | undefined;
    vi.spyOn(outbox, 'add').mockImplementationOnce((async (
      tx: unknown,
      message: { id: string },
    ) => {
      // Written in the transaction, which then fails.
      await add(tx, message as never);
      recorded = message.id;
      throw new Error('Connection terminated unexpectedly');
    }) as never);
    quietFailures();

    await t
      .http()
      .post('/api/v1/walls/me/posts')
      .set(person.auth)
      .send({ content: 'Never there', visibility: 'public' })
      .expect(500);

    expect(recorded).toBeDefined();
    const left = await t.app
      .get(DataSource)
      .query('SELECT 1 FROM nest_outbox.messages WHERE id = $1', [recorded]);
    expect(left).toEqual([]);
    const wall = await t
      .http()
      .get(`/api/v1/walls/${person.account.username}/posts`)
      .set(person.auth)
      .expect(200);
    expect(wall.body.items).toEqual([]);
  });

  it('hands off again what failed, with the same activity ids', async () => {
    const person = await registerUser(t);
    const inbox = `/users/${person.account.username}/inbox`;
    const follow = remoteActivity(remote, 'Follow', actorUri(t, person));
    expect(await deliver(t, remote, inbox, follow)).toBe(202);
    await until(async () => {
      const res = await t
        .http()
        .get('/api/v1/friends/requests')
        .query({ direction: 'incoming' })
        .set(person.auth)
        .expect(200);
      return res.body.items.length === 1;
    });
    const warned = quietFailures();
    const { calls } = handOffs({ failing: 1 });

    await t
      .http()
      .post(
        `/api/v1/friends/requests/${encodeURIComponent(remoteHandle(remote))}/accept`,
      )
      .set(person.auth)
      .expect(200);

    // The first try failed: the message stays, its try counted, and is
    // tried again.
    await until(async () => (await waiting('friend.accepted'))?.attempts === 1);
    const { id } = (await waiting('friend.accepted'))!;
    const accept = await remote.waitFor(
      (activity) =>
        activity.type === 'Accept' &&
        (activity.object as Received | undefined)?.id === follow.id,
    );
    expect(accept.id).toBe(`${actorUri(t, person)}#accepts/${id}`);
    expect(calls).toEqual([
      { type: 'Accept', id: accept.id, failed: true },
      { type: 'Accept', id: accept.id, failed: false },
      { type: 'Follow', id: expect.any(String), failed: false },
    ]);
    await until(async () => (await waiting('friend.accepted')) === undefined);
    // Logged by its topic and id, and what failed: nobody's address.
    expect(warned).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(
          `^Retrying friend\\.accepted ${id} in \\d+ms \\(attempt 1 of 25 failed\\): HandOffError: Sending a friendship change failed: Error$`,
        ),
      ),
    );
  });

  it('hands off a post’s changes in the order they were made, one after the other', async () => {
    const person: Person = await registerUser(t);
    await befriendRemote(t, person, remote);
    quietFailures();
    const { calls } = handOffs({ failing: 1 });

    const post = await t
      .http()
      .post('/api/v1/walls/me/posts')
      .set(person.auth)
      .send({ content: 'First', visibility: 'public' })
      .expect(201);
    const { id, url } = post.body as { id: string; url: string };
    // Its Create failed and waits for its next try; the edit made
    // meanwhile waits behind it, though it could go at once.
    await until(async () => calls.length === 1);
    await t
      .http()
      .patch(`/api/v1/posts/${id}`)
      .set(person.auth)
      .send({ content: 'Edited' })
      .expect(200);
    await remote.waitFor(
      (activity) =>
        activity.type === 'Update' &&
        (activity.object as Received | undefined)?.id === url,
    );

    const ofPost = calls.filter((call) => call.id.startsWith(url));
    expect(ofPost.map(({ type, failed }) => ({ type, failed }))).toEqual([
      { type: 'Create', failed: true },
      { type: 'Create', failed: false },
      { type: 'Update', failed: false },
    ]);
    // The Create tried again is the same activity: its id is the post's.
    expect(ofPost[0].id).toBe(`${url}#create`);
    expect(ofPost[1].id).toBe(`${url}#create`);
  });

  // Each runs out a try of a second, or two, and waits for the retries.
  describe('a try that runs out of time', { timeout: 20_000 }, () => {
    /** A person befriended with the remote. */
    const befriended = async () => {
      const person: Person = await registerUser(t);
      await befriendRemote(t, person, remote);
      return person;
    };
    /** A post of `person`'s, made now, and its edit. */
    const posted = async (person: Person) => {
      const edit = () =>
        t
          .http()
          .patch(`/api/v1/posts/${id}`)
          .set(person.auth)
          .send({ content: 'Edited' })
          .expect(200);
      const res = await t
        .http()
        .post('/api/v1/walls/me/posts')
        .set(person.auth)
        .send({ content: 'First', visibility: 'public' })
        .expect(201);
      const { id, url } = res.body as { id: string; url: string };
      return { edit, url };
    };
    const tries = async () => (await waiting('post.created'))?.attempts ?? 0;

    it('lets nothing later of its key reach Fedify before a send it had under way', async () => {
      quietFailures();
      const person = await befriended();
      const { reached, release } = handOffs({ holding: 1 });
      const { edit, url } = await posted(person);
      // Its Create is under way and stays so: the relay stops waiting for
      // it, tries the message again (which waits for that send, and runs
      // out of time too), and the edit made meanwhile waits behind both.
      await until(async () => (await tries()) >= 1);
      await edit();
      await until(async () => (await tries()) >= 2);
      expect(reached.filter((sent) => sent.id.startsWith(url))).toEqual([]);

      release();
      await remote.waitFor(
        (activity) =>
          activity.type === 'Update' &&
          (activity.object as Received | undefined)?.id === url,
      );
      expect(
        reached
          .filter((sent) => sent.id.startsWith(url))
          .map((sent) => sent.type),
      ).toEqual(['Create', 'Create', 'Update']);
    });

    it('sends nothing once its time is up', async () => {
      quietFailures();
      const person = await befriended();
      const { reached } = handOffs();
      // The first try is held up reading the post, past its time.
      const posts = t.app.get(FederatedPosts);
      const find = posts.find.bind(posts);
      let resume!: () => void;
      const resumed = new Promise<void>((resolve) => (resume = resolve));
      vi.spyOn(posts, 'find').mockImplementationOnce(async (...args) => {
        await resumed;
        return find(...args);
      });
      const delivered = vi.spyOn(t.app.get(FederationDelivery), 'created');
      const { edit, url } = await posted(person);
      await until(async () => (await tries()) >= 1);
      // The next try sends the Create, and the edit goes after it.
      await edit();
      await remote.waitFor(
        (activity) =>
          activity.type === 'Update' &&
          (activity.object as Received | undefined)?.id === url,
      );

      // The first try goes on, and ends without sending anything.
      resume();
      await expect(delivered.mock.results[0].value).rejects.toThrow();
      expect(
        reached
          .filter((sent) => sent.id.startsWith(url))
          .map((sent) => sent.type),
      ).toEqual(['Create', 'Update']);
    });
  });

  it('hands off after a restart what was committed before it', async () => {
    const person = await registerUser(t);
    const actor = actorUri(t, person);
    const asked = (activity: Received) =>
      activity.type === 'Follow' && activity.actor === actor;
    // As if the process stopped right after the commit.
    await t.app.get(OutboxRelay).stop();

    await t
      .http()
      .post('/api/v1/friends/requests')
      .set(person.auth)
      .send({ address: remoteHandle(remote) })
      .expect(200);
    expect(await waiting('friend.requested')).toMatchObject({ attempts: 0 });
    expect(remote.received.some(asked)).toBe(false);

    await t.app.close();
    t = await app();

    await remote.waitFor(asked);
    await until(async () => (await waiting('friend.requested')) === undefined);
  });
});
