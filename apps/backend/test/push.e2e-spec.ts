import { DataSource } from 'typeorm';
import { RefreshCookie } from '../src/auth/refresh-cookie.js';
import { ActivityLog } from '../src/common/activity-log.js';
import { Notification } from '../src/notifications/notification.entity.js';
import { PushSubscription } from '../src/notifications/push-subscription.entity.js';
import { PushSubscriptionsService } from '../src/notifications/push-subscriptions.service.js';
import { WebPushService } from '../src/notifications/web-push.service.js';
import {
  createTestApp,
  newAccount,
  registerUser,
  type TestApp,
} from './support/app.js';
import {
  FakeBrowser,
  FakePushService,
  TEST_VAPID as VAPID,
} from './support/push.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

describe('Web Push (e2e)', () => {
  let t: TestApp;
  let off: TestApp;
  const service = new FakePushService();
  let browsers = 0;

  beforeAll(async () => {
    await service.start();
    t = await createTestApp({ vapid: VAPID });
    off = await createTestApp();
  });

  afterAll(async () => {
    await Promise.all([t.app.close(), off.app.close()]);
    await service.stop();
  });

  const http = () => t.http();
  const name = (person: Person) => person.account.username;
  const register = () =>
    registerUser(t, { ...newAccount(), locale: 'en' } as ReturnType<
      typeof newAccount
    >);
  const browser = () => {
    browsers += 1;
    return new FakeBrowser(`${service.base}/push/${browsers}`);
  };
  /** The refresh cookie: a subscription belongs to that sign-in. */
  const cookie = (app: TestApp, person: Person) =>
    `${app.app.get(RefreshCookie).name}=${person.refresh}`;
  const subscribe = (person: Person, device: FakeBrowser, app = t) =>
    app
      .http()
      .post('/api/v1/auth/push-subscription')
      .set(person.auth)
      .set('Origin', app.origin)
      .set('Cookie', cookie(app, person))
      .send(device.subscription());
  const askFriend = (from: Person, to: Person) =>
    http()
      .post('/api/v1/friends/requests')
      .set(from.auth)
      .send({ address: name(to) })
      .expect(200);
  const pathOf = (device: FakeBrowser) => new URL(device.endpoint).pathname;
  const subscriptions = () =>
    t.app.get(DataSource).getRepository(PushSubscription);
  const eventually = <T>(check: () => T | Promise<T>) =>
    vi.waitFor(check, { timeout: 5000, interval: 50 });
  /**
   * The browser's subscription once its one push has been sent and the job
   * has recorded it: the push service has the request before the job writes
   * its success, which would undo a count a test sets meanwhile.
   */
  const delivered = async (device: FakeBrowser) => {
    await eventually(() => expect(service.to(pathOf(device))).toHaveLength(1));
    return eventually(async () => {
      const row = await subscriptions().findOneByOrFail({
        endpoint: device.endpoint,
      });
      expect(row.lastSuccessAt).not.toBeNull();
      return row;
    });
  };

  it('gives the web app the public key, or null with push off', async () => {
    const on = await http().get('/api/v1/instance').expect(200);
    expect(on.body.push).toEqual({ publicKey: VAPID.publicKey });
    const without = await off.http().get('/api/v1/instance').expect(200);
    expect(without.body.push).toBeNull();
  });

  it('sends a new notification to the browser, encrypted, without what was written', async () => {
    const olena = await register();
    const ivan = await register();
    const device = browser();
    await subscribe(ivan, device).expect(204);

    await askFriend(olena, ivan);
    const [request] = await eventually(() => {
      const got = service.to(pathOf(device));
      expect(got).toHaveLength(1);
      return got;
    });
    expect(request.headers).toMatchObject({
      ttl: '86400',
      urgency: 'high',
      'content-encoding': 'aes128gcm',
      topic: expect.stringMatching(/^[A-Za-z0-9_-]{1,32}$/),
      authorization: expect.stringMatching(/^vapid t=.+, k=/),
    });
    expect(device.decrypt(request.body)).toEqual({
      id: expect.any(String),
      type: 'friend_request',
      title: name(olena),
      body: 'wants to be friends',
      url: `/u/${name(olena)}`,
      tag: expect.any(String),
      unread: 1,
    });
  });

  it('writes in the language of the person it is for', async () => {
    const olena = await register();
    const ivan = await registerUser(t, {
      ...newAccount(),
      locale: 'uk',
    } as ReturnType<typeof newAccount>);
    const device = browser();
    await subscribe(ivan, device).expect(204);
    await askFriend(olena, ivan);
    const [request] = await eventually(() => {
      const got = service.to(pathOf(device));
      expect(got).toHaveLength(1);
      return got;
    });
    expect(device.decrypt(request.body)).toMatchObject({
      body: 'хоче дружити з вами',
    });
  });

  it('keeps the subscription the app sends again at each start', async () => {
    const ivan = await register();
    const device = browser();
    await subscribe(ivan, device).expect(204);
    const [first] = await subscriptions().findBy({ endpoint: device.endpoint });
    await subscribe(ivan, device).expect(204);
    expect(await subscriptions().findBy({ endpoint: device.endpoint })).toEqual(
      [expect.objectContaining({ id: first.id })],
    );
  });

  it('keeps one subscription when several tabs send it at once', async () => {
    const ivan = await register();
    const device = browser();
    const record = vi.spyOn(t.app.get(ActivityLog), 'record');
    try {
      const answers = await Promise.all(
        Array.from({ length: 5 }, () => subscribe(ivan, device)),
      );
      expect(answers.map(({ status }) => status)).toEqual(Array(5).fill(204));
      expect(await subscriptions().countBy({ endpoint: device.endpoint })).toBe(
        1,
      );
      expect(
        record.mock.calls.filter(([event]) => event === 'push.subscribed'),
      ).toHaveLength(1);
    } finally {
      record.mockRestore();
    }
  });

  it('replaces what the sign-in or the browser had subscribed before', async () => {
    const ivan = await register();
    const olena = await register();
    const first = browser();
    await subscribe(ivan, first).expect(204);
    const { userId } = await subscriptions().findOneByOrFail({
      endpoint: first.endpoint,
    });
    // New keys for the same address, then a new address for the sign-in.
    const rekeyed = new FakeBrowser(first.endpoint);
    await subscribe(ivan, rekeyed).expect(204);
    expect(await subscriptions().findBy({ userId })).toEqual([
      expect.objectContaining({ p256dh: rekeyed.subscription().keys.p256dh }),
    ]);
    const second = browser();
    await subscribe(ivan, second).expect(204);
    expect(await subscriptions().findBy({ userId })).toEqual([
      expect.objectContaining({ endpoint: second.endpoint }),
    ]);
    // Someone else signs in on that browser.
    await subscribe(olena, second).expect(204);
    expect(await subscriptions().findBy({ endpoint: second.endpoint })).toEqual(
      [expect.objectContaining({ userId: expect.not.stringMatching(userId) })],
    );
    expect(await subscriptions().countBy({ userId })).toBe(0);
  });

  it('drops a subscription the push service no longer knows', async () => {
    const olena = await register();
    const ivan = await register();
    const device = browser();
    await subscribe(ivan, device).expect(204);
    service.status = 410;
    try {
      await askFriend(olena, ivan);
      await eventually(async () =>
        expect(
          await subscriptions().countBy({ endpoint: device.endpoint }),
        ).toBe(0),
      );
    } finally {
      service.status = 201;
    }
  });

  it('keeps a subscription through a push service outage, and drops one it keeps refusing', async () => {
    const olena = await register();
    const ivan = await register();
    const device = browser();
    await subscribe(ivan, device).expect(204);
    await askFriend(olena, ivan);
    const { id: subscriptionId, userId } = await delivered(device);
    const { id: notificationId } = await t.app
      .get(DataSource)
      .getRepository(Notification)
      .findOneByOrFail({ recipientUserId: userId });
    const push = t.app.get(PushSubscriptionsService);
    // One refusal short of dropping it.
    await subscriptions().update({ id: subscriptionId }, { failureCount: 4 });
    try {
      service.status = 503;
      for (let i = 0; i < 3; i++) {
        await expect(
          push.deliver({ notificationId, subscriptionId }),
        ).rejects.toThrow();
      }
      expect(
        await subscriptions().findOneBy({ id: subscriptionId }),
      ).toMatchObject({ failureCount: 4 });

      service.status = 400;
      await push.deliver({ notificationId, subscriptionId });
      expect(await subscriptions().countBy({ id: subscriptionId })).toBe(0);
    } finally {
      service.status = 201;
    }
  });

  it('counts a refusal from where the count is, not from what it read before sending', async () => {
    const olena = await register();
    const ivan = await register();
    const device = browser();
    await subscribe(ivan, device).expect(204);
    await askFriend(olena, ivan);
    const { id: subscriptionId, userId } = await delivered(device);
    const { id: notificationId } = await t.app
      .get(DataSource)
      .getRepository(Notification)
      .findOneByOrFail({ recipientUserId: userId });
    const push = t.app.get(PushSubscriptionsService);
    const webPush = t.app.get(WebPushService);
    const send = webPush.send.bind(webPush);
    // Read one refusal short of dropping it; another push to the browser
    // goes through while this one is on its way, and the count starts again.
    await subscriptions().update({ id: subscriptionId }, { failureCount: 4 });
    const racing = vi
      .spyOn(webPush, 'send')
      .mockImplementationOnce(async (...args) => {
        await subscriptions().update(
          { id: subscriptionId },
          { failureCount: 0 },
        );
        return send(...args);
      });
    try {
      service.status = 400;
      await push.deliver({ notificationId, subscriptionId });
      expect(
        await subscriptions().findOneBy({ id: subscriptionId }),
      ).toMatchObject({ failureCount: 1 });
    } finally {
      racing.mockRestore();
      service.status = 201;
    }
  });

  it('sends nothing once that sign-in has ended, and forgets the browser', async () => {
    const olena = await register();
    const ivan = await register();
    const device = browser();
    await subscribe(ivan, device).expect(204);
    await http()
      .post('/api/v1/auth/logout')
      .set('Origin', t.origin)
      .set('Cookie', cookie(t, ivan))
      .expect(204);

    await askFriend(olena, ivan);
    await eventually(async () =>
      expect(await subscriptions().countBy({ endpoint: device.endpoint })).toBe(
        0,
      ),
    );
    expect(service.to(pathOf(device))).toEqual([]);
  });

  it('sends nothing to a sign-in that can no longer refresh', async () => {
    const olena = await register();
    const ivan = await register();
    const device = browser();
    await subscribe(ivan, device).expect(204);
    const { sessionFamilyId } = await subscriptions().findOneByOrFail({
      endpoint: device.endpoint,
    });
    // Idle past its refresh token's end: gone from the sign-ins list too.
    await t.app
      .get(DataSource)
      .query(
        `UPDATE refresh_tokens SET expires_at = now() - interval '1 day' WHERE family_id = $1`,
        [sessionFamilyId],
      );

    await askFriend(olena, ivan);
    await eventually(async () =>
      expect(await subscriptions().countBy({ endpoint: device.endpoint })).toBe(
        0,
      ),
    );
    expect(service.to(pathOf(device))).toEqual([]);
  });

  it('sends nothing after the browser unsubscribes', async () => {
    const olena = await register();
    const ivan = await register();
    const device = browser();
    await subscribe(ivan, device).expect(204);
    await http()
      .delete('/api/v1/auth/push-subscription')
      .set(ivan.auth)
      .set('Origin', t.origin)
      .send({ endpoint: device.endpoint })
      .expect(204);
    expect(await subscriptions().countBy({ endpoint: device.endpoint })).toBe(
      0,
    );
    // A request that is pushed elsewhere shows the job ran.
    const other = browser();
    const petro = await register();
    await subscribe(petro, other).expect(204);
    await askFriend(olena, ivan);
    await askFriend(olena, petro);
    await eventually(() => expect(service.to(pathOf(other))).toHaveLength(1));
    expect(service.to(pathOf(device))).toEqual([]);
  });

  it('takes a subscription only with the sign-in, with push on, to an http(s) address', async () => {
    const ivan = await register();
    const device = browser();
    const noCookie = await http()
      .post('/api/v1/auth/push-subscription')
      .set(ivan.auth)
      .set('Origin', t.origin)
      .send(device.subscription())
      .expect(401);
    expect(noCookie.body.errorCode).toBe('SESSION_ENDED');

    const offPerson = await registerUser(off);
    const disabled = await subscribe(offPerson, device, off).expect(404);
    expect(disabled.body.errorCode).toBe('PUSH_DISABLED');

    const bad = await subscribe(
      ivan,
      new FakeBrowser('ftp://push.example.org/1'),
    ).expect(422);
    expect(bad.body.errorCode).toBe('PUSH_ENDPOINT_UNSUPPORTED');

    await http()
      .post('/api/v1/auth/push-subscription')
      .set(ivan.auth)
      .set('Origin', t.origin)
      .set('Cookie', cookie(t, ivan))
      .send({ endpoint: device.endpoint, keys: { p256dh: 'x', auth: 'y' } })
      .expect(400);
    // The right length, but no point on the curve: it could never encrypt.
    await http()
      .post('/api/v1/auth/push-subscription')
      .set(ivan.auth)
      .set('Origin', t.origin)
      .set('Cookie', cookie(t, ivan))
      .send({
        ...device.subscription(),
        keys: { p256dh: 'A'.repeat(87), auth: device.subscription().keys.auth },
      })
      .expect(400);
  });

  describe('to the phone app', () => {
    const APP = { 'X-Pletyvo-App': 'ios/1.0.0' };
    const registerPhone = async (app = t) => {
      const account = newAccount();
      const { body } = await app
        .http()
        .post('/api/v1/auth/app/register')
        .set(APP)
        .send({ ...account, locale: 'en' })
        .expect(201);
      return {
        account,
        access: body.accessToken as string,
        refresh: body.refreshToken as string,
        auth: { Authorization: `Bearer ${body.accessToken as string}` },
      };
    };
    const subscribePhone = (person: Person, device: FakeBrowser, app = t) =>
      app
        .http()
        .post('/api/v1/auth/app/push-subscription')
        .set(person.auth)
        .set(APP)
        .send({ refreshToken: person.refresh, ...device.subscription() });

    it('sends notifications to the app, until its sign-in ends', async () => {
      const ivan = await registerPhone();
      const device = browser();
      await subscribePhone(ivan, device).expect(204);
      const olena = await register();
      await askFriend(olena, ivan);
      const pushed = (times: number) =>
        eventually(() => {
          const got = service.to(pathOf(device));
          expect(got).toHaveLength(times);
          return got[times - 1];
        });
      expect(device.decrypt((await pushed(1)).body)).toMatchObject({
        type: 'friend_request',
        title: name(olena),
        body: 'wants to be friends',
      });

      // The next token is of the same sign-in.
      const { body: next } = await http()
        .post('/api/v1/auth/app/refresh')
        .set(APP)
        .send({ refreshToken: ivan.refresh, attempt: 'a'.repeat(22) })
        .expect(200);
      await askFriend(await register(), ivan);
      await pushed(2);

      await http()
        .post('/api/v1/auth/app/logout')
        .set(APP)
        .send({ refreshToken: next.refreshToken })
        .expect(204);
      await askFriend(await register(), ivan);
      await eventually(async () =>
        expect(
          await subscriptions().countBy({ endpoint: device.endpoint }),
        ).toBe(0),
      );
      expect(service.to(pathOf(device))).toHaveLength(2);
    });

    it('sends nothing after the app unsubscribes', async () => {
      const ivan = await registerPhone();
      const device = browser();
      await subscribePhone(ivan, device).expect(204);
      const unsubscribe = () =>
        http()
          .delete('/api/v1/auth/app/push-subscription')
          .set(ivan.auth)
          .send({ endpoint: device.endpoint });
      const refused = await unsubscribe().expect(403);
      expect(refused.body.errorCode).toBe('APP_HEADER_REQUIRED');
      expect(await subscriptions().countBy({ endpoint: device.endpoint })).toBe(
        1,
      );
      await unsubscribe().set(APP).expect(204);
      expect(await subscriptions().countBy({ endpoint: device.endpoint })).toBe(
        0,
      );
    });

    it('takes a subscription only from the app, with its own sign-in and push on', async () => {
      const ivan = await registerPhone();
      const olena = await registerPhone();
      const device = browser();
      const path = '/api/v1/auth/app/push-subscription';
      const body = { refreshToken: ivan.refresh, ...device.subscription() };
      const noHeader = await http().post(path).set(ivan.auth).send(body);
      expect(noHeader.status).toBe(403);
      expect(noHeader.body.errorCode).toBe('APP_HEADER_REQUIRED');
      await http().post(path).set(APP).send(body).expect(401);

      for (const refresh of [olena.refresh, 'a'.repeat(43)]) {
        const res = await subscribePhone({ ...ivan, refresh }, device);
        expect(res.status).toBe(401);
        expect(res.body.errorCode).toBe('SESSION_ENDED');
      }
      // The web's cookie names no sign-in here.
      const web = await register();
      const cookieOnly = await http()
        .post(path)
        .set(web.auth)
        .set(APP)
        .set('Cookie', cookie(t, web))
        .send(device.subscription())
        .expect(400);
      expect(cookieOnly.body.issues).toMatchObject([{ path: 'refreshToken' }]);

      const bad = await subscribePhone(
        ivan,
        new FakeBrowser('ftp://push.example.org/1'),
      ).expect(422);
      expect(bad.body.errorCode).toBe('PUSH_ENDPOINT_UNSUPPORTED');
      const disabled = await subscribePhone(
        await registerPhone(off),
        device,
        off,
      ).expect(404);
      expect(disabled.body.errorCode).toBe('PUSH_DISABLED');
      expect(await subscriptions().countBy({ endpoint: device.endpoint })).toBe(
        0,
      );
    });
  });
});
