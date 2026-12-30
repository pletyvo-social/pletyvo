import { generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';
import { seal } from './address.ts';
import { appleUrl } from './apns.ts';
import type { Config } from './config.ts';
import { createRelay } from './server.ts';
import { FakeApns } from './test/fakeApns.ts';
import { TestPhone } from './test/phone.ts';

const PUBLIC_URL = 'https://push.example.org';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const message = JSON.stringify({
  type: 'message',
  title: 'Олена',
  body: 'Нове повідомлення',
  url: '/messages/01a269bd-64c5-7460-a9ef-c35d762210bf',
});

describe('the push relay', () => {
  const apple = new FakeApns();
  const appleKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const server = {
    ...generateVAPIDKeys(),
    subject: 'mailto:admin@example.org',
  };
  const log: string[] = [];
  let now = Date.now();
  let config: Config;
  let relay: Server;
  /** Where it listens: a proxy brings what comes for PUBLIC_URL here. */
  let base: string;

  beforeAll(async () => {
    await apple.start();
    config = {
      PUBLIC_URL,
      PORT: 8080,
      RELAY_KEY: randomBytes(32),
      APNS_KEY: appleKeys.privateKey,
      APNS_KEY_ID: 'ABC123DEFG',
      APNS_TEAM_ID: 'DEF123GHIJ',
      APNS_TOPIC: 'social.pletyvo.app',
      APNS_URL: apple.url,
    };
    relay = createRelay(config, {
      log: (line) => log.push(line),
      now: () => now,
      timeout: 250,
    });
    await new Promise<void>((resolve) => relay.listen(0, resolve));
    base = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  });
  beforeEach(() => {
    apple.answer = { status: 200 };
    log.length = 0;
    now = Date.now();
  });
  afterAll(async () => {
    await new Promise((resolve) => relay.close(resolve));
    await apple.stop();
  });

  /** What Apple reads in the relay's key token, if its signature is good. */
  const readToken = (token: string) => {
    const [header, claims, signature] = token.split('.') as [
      string,
      string,
      string,
    ];
    const good = verify(
      'sha256',
      Buffer.from(`${header}.${claims}`),
      { key: appleKeys.publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'),
    );
    expect(good).toBe(true);
    const read = (part: string) =>
      JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<
        string,
        unknown
      >;
    return { header: read(header), claims: read(claims) };
  };

  const register = (body: unknown) =>
    fetch(`${base}/v1/addresses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  /** The address the relay gives `phone`, for pushes of `server`. */
  const addressOf = async (phone: TestPhone): Promise<string> => {
    const response = await register({
      deviceToken: phone.deviceToken,
      serverKey: server.publicKey,
      sandbox: false,
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { endpoint: string }).endpoint;
  };

  type Options = Partial<Parameters<typeof generateRequestDetails>[2]>;
  /** The request a Pletyvo server makes for a push. */
  const made = (
    endpoint: string,
    phone: TestPhone,
    { text = message, ...options }: Options & { text?: string } = {},
  ) => {
    const { headers, body } = generateRequestDetails(
      { endpoint, keys: phone.keys },
      text,
      { vapidDetails: server, TTL: 86_400, ...options },
    );
    return { headers: headers as Record<string, string>, body };
  };
  const post = (
    endpoint: string,
    { headers, body }: { headers: Record<string, string>; body: Buffer },
  ) =>
    fetch(endpoint.replace(PUBLIC_URL, base), {
      method: 'POST',
      headers,
      body: new Uint8Array(body),
    });
  const push = (
    endpoint: string,
    phone: TestPhone,
    options?: Parameters<typeof made>[2],
  ) => post(endpoint, made(endpoint, phone, options));

  it('gives a phone an address that shows nothing of it', async () => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    expect(endpoint).toMatch(/^https:\/\/push\.example\.org\/p\/[\w-]{100,}$/);
    expect(endpoint).not.toContain(phone.deviceToken);
    expect(endpoint).not.toContain(server.publicKey);
  });

  it('gives no address for what is no phone or no server', async () => {
    const good = {
      deviceToken: new TestPhone().deviceToken,
      serverKey: server.publicKey,
      sandbox: true,
    };
    expect((await register(good)).status).toBe(201);
    for (const bad of [
      'not JSON',
      'null',
      { ...good, deviceToken: undefined },
      { ...good, deviceToken: '' },
      { ...good, deviceToken: 'abc' },
      { ...good, deviceToken: `${good.deviceToken}/../x` },
      { ...good, deviceToken: 'ab'.repeat(101) },
      { ...good, serverKey: server.privateKey },
      { ...good, serverKey: `${good.serverKey}A` },
      { ...good, sandbox: 'yes' },
    ]) {
      expect((await register(bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it('passes a push on that only the phone can read', async () => {
    const phone = new TestPhone();
    const response = await push(await addressOf(phone), phone);
    expect(response.status).toBe(201);
    const [got, ...rest] = apple.to(phone.deviceToken);
    expect(rest).toEqual([]);
    expect(got!.headers).toMatchObject({
      ':method': 'POST',
      'apns-topic': 'social.pletyvo.app',
      'apns-push-type': 'alert',
    });
    expect(got!.payload.aps).toEqual({
      alert: { 'title-loc-key': 'push.title', 'loc-key': 'push.general' },
      'mutable-content': 1,
      sound: 'default',
    });
    expect(Object.keys(got!.payload)).toEqual(['aps', 'e']);
    expect(phone.read(got!.payload)).toBe(message);
    expect(Buffer.from(got!.payload.e, 'base64').toString()).not.toContain(
      'Олена',
    );
  });

  // The last column: whether whoever runs the relay reads of it in the log.
  it.each([
    ['takes it', { status: 200 }, 201, false],
    ['lost the app', { status: 410, reason: 'Unregistered' }, 410, false],
    ['ended the token', { status: 410, reason: 'ExpiredToken' }, 410, false],
    [
      'knows no such phone',
      { status: 400, reason: 'BadDeviceToken' },
      410,
      true,
    ],
    [
      'knows it by another app',
      { status: 400, reason: 'DeviceTokenNotForTopic' },
      410,
      true,
    ],
    [
      'finds it too large',
      { status: 413, reason: 'PayloadTooLarge' },
      413,
      true,
    ],
    ['has too many', { status: 429, reason: 'TooManyRequests' }, 503, true],
    ['fails', { status: 500, reason: 'InternalServerError' }, 503, true],
    ['stops', { status: 503, reason: 'Shutdown' }, 503, true],
    ['stays silent', 'none' as const, 503, true],
    ['hangs up', 'hang up' as const, 503, true],
  ])('when Apple %s', async (_, answer, status, logged) => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    apple.answer = answer;
    expect((await push(endpoint, phone)).status).toBe(status);
    expect(log).toHaveLength(logged ? 1 : 0);
    // The next one goes through: nothing is left of the last.
    apple.answer = { status: 200 };
    expect((await push(endpoint, phone)).status).toBe(201);
  });

  it.each([
    [403, 'InvalidProviderToken'],
    [403, 'ExpiredProviderToken'],
    [400, 'BadTopic'],
    [404, 'BadPath'],
  ])(
    'says in its log that it is set up wrong, and "later" to the server (%i %s)',
    async (status, reason) => {
      const phone = new TestPhone();
      const endpoint = await addressOf(phone);
      apple.answer = { status, reason };
      expect((await push(endpoint, phone)).status).toBe(503);
      expect(log).toEqual([expect.stringContaining(`${status} ${reason}`)]);
    },
  );

  it('says "later" while Apple can’t be reached, and connects once it can', async () => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    await apple.stop();
    expect((await push(endpoint, phone)).status).toBe(503);
    expect((await push(endpoint, phone)).status).toBe(503);
    expect(log.join('\n')).toContain('ECONNREFUSED');
    await apple.start();
    expect((await push(endpoint, phone)).status).toBe(201);
  });

  it('connects again after Apple closed the connection', async () => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    await push(endpoint, phone);
    const before = apple.connections;
    await push(endpoint, phone);
    expect(apple.connections).toBe(before);
    apple.closeConnections();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await push(endpoint, phone)).status).toBe(201);
    expect(apple.connections).toBe(before + 1);
  });

  it('leaves a connection that went silent', async () => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    await push(endpoint, phone);
    const before = apple.connections;
    apple.answer = 'none';
    expect((await push(endpoint, phone)).status).toBe(503);
    apple.answer = { status: 200 };
    expect((await push(endpoint, phone)).status).toBe(201);
    expect(apple.connections).toBe(before + 1);
  });

  it('sends many at once over a new connection, on which Apple first takes one', async () => {
    const phones = Array.from({ length: 20 }, () => new TestPhone());
    const endpoints = await Promise.all(phones.map(addressOf));
    apple.closeConnections();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const before = apple.connections;
    const answers = await Promise.all(
      phones.map((phone, n) => push(endpoints[n]!, phone)),
    );
    expect(answers.map(({ status }) => status)).toEqual(phones.map(() => 201));
    expect(apple.connections).toBe(before + 1);
  });

  it('makes a new key token before an hour is over, and not each time', async () => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    const start = now;
    const tokenAt = async (minutes: number) => {
      now = start + minutes * MINUTE;
      expect((await push(endpoint, phone)).status).toBe(201);
      const { authorization } = apple.to(phone.deviceToken).at(-1)!.headers;
      expect(authorization).toMatch(/^bearer /);
      const token = authorization!.slice('bearer '.length);
      const { header, claims } = readToken(token);
      expect(header).toEqual({ alg: 'ES256', kid: 'ABC123DEFG' });
      expect(claims).toEqual({ iss: 'DEF123GHIJ', iat: expect.any(Number) });
      // Apple refuses one that is over an hour old, or from the future.
      const age = now / 1000 - (claims.iat as number);
      expect(age).toBeGreaterThanOrEqual(0);
      expect(age).toBeLessThan(3600);
      return token;
    };
    // The one the tests before this may have left is over by then.
    const first = await tokenAt(120);
    // Apple allows a new one every 20 minutes.
    expect(await tokenAt(121)).toBe(first);
    expect(await tokenAt(141)).toBe(first);
    const second = await tokenAt(179);
    expect(second).not.toBe(first);
    expect(await tokenAt(180)).toBe(second);
    // The clock was wrong and is set back.
    expect(await tokenAt(0)).not.toBe(second);
  });

  it('sends what the server asked for', async () => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    const sent = async (options: Options) => {
      expect((await push(endpoint, phone, options)).status).toBe(201);
      const { headers } = apple.to(phone.deviceToken).at(-1)!;
      return {
        topic: headers['apns-collapse-id'],
        priority: headers['apns-priority'],
        expires: Number(headers['apns-expiration']),
      };
    };
    const seconds = Math.floor(now / 1000);
    expect(
      await sent({ topic: 'a_Topic-1', urgency: 'high', TTL: 3600 }),
    ).toEqual({ topic: 'a_Topic-1', priority: '10', expires: seconds + 3600 });
    expect(await sent({ urgency: 'normal', TTL: 0 })).toEqual({
      topic: undefined,
      priority: '5',
      // Now or never.
      expires: 0,
    });
    // Apple keeps a push for 30 days at most.
    expect(await sent({ urgency: 'low', TTL: 10 ** 12 })).toEqual({
      topic: undefined,
      priority: '5',
      expires: seconds + (30 * DAY) / 1000,
    });
  });

  it('refuses a push it can’t pass on as it was meant', async () => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    const good = made(endpoint, phone, { topic: 'a', urgency: 'high' });
    const without = (name: string) => ({
      ...good,
      headers: Object.fromEntries(
        Object.entries(good.headers).filter(([key]) => key !== name),
      ),
    });
    const withHeader = (name: string, value: string) => ({
      ...good,
      headers: { ...good.headers, [name]: value },
    });
    for (const [what, bad] of Object.entries({
      'no TTL': without('TTL'),
      'TTL below zero': withHeader('TTL', '-1'),
      'TTL in words': withHeader('TTL', 'a day'),
      'no encoding': without('Content-Encoding'),
      'an encoding the app can’t read': withHeader(
        'Content-Encoding',
        'aesgcm',
      ),
      'a long topic': withHeader('Topic', 'a'.repeat(33)),
      'an unknown urgency': withHeader('Urgency', 'now'),
    })) {
      expect((await post(endpoint, bad)).status, what).toBe(400);
    }
    expect(apple.to(phone.deviceToken)).toEqual([]);
    expect((await post(endpoint, good)).status).toBe(201);
  });

  it('takes a push only from the server the address was made for', async () => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    const other = { ...generateVAPIDKeys(), subject: server.subject };
    const byOther = await push(endpoint, phone, { vapidDetails: other });
    expect(byOther.status).toBe(403);
    // Signed for another push service, and not signed at all.
    const elsewhere = made('https://fcm.googleapis.com/x', phone);
    expect((await post(endpoint, elsewhere)).status).toBe(403);
    const { headers, body } = made(endpoint, phone);
    const { Authorization: _, ...unsigned } = headers;
    expect((await post(endpoint, { headers: unsigned, body })).status).toBe(
      403,
    );
    expect(apple.to(phone.deviceToken)).toEqual([]);
  });

  it('answers 404 to an address it can’t open', async () => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    const foreign = seal(
      {
        deviceToken: phone.deviceToken,
        serverKey: server.publicKey,
        sandbox: false,
      },
      randomBytes(32),
    );
    for (const address of [
      `${PUBLIC_URL}/p/`,
      `${PUBLIC_URL}/p/abc`,
      `${PUBLIC_URL}/p/${foreign}`,
      `${endpoint}A`,
      `${endpoint}?a=1`,
      endpoint.replace('/p/', '/q/'),
      `${PUBLIC_URL}/`,
    ]) {
      expect((await push(address, phone)).status, address).toBe(404);
    }
    const get = await fetch(endpoint.replace(PUBLIC_URL, base));
    expect(get.status).toBe(404);
    expect(apple.to(phone.deviceToken)).toEqual([]);
  });

  it('refuses a push that Apple would find too large', async () => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    // What the text may take: the encryption adds 103 bytes, base64 a third,
    // and the rest of the payload 118.
    const largest = 'x'.repeat(2879);
    expect((await push(endpoint, phone, { text: largest })).status).toBe(201);
    expect(apple.to(phone.deviceToken)).toHaveLength(1);
    expect(apple.to(phone.deviceToken)[0]!.bytes).toBeLessThanOrEqual(4096);
    const over = await push(endpoint, phone, { text: `${largest}x` });
    expect(over.status).toBe(413);
    expect(apple.to(phone.deviceToken)).toHaveLength(1);
  });

  it.each([
    ['says so at once', { 'content-length': '50000000' }],
    ['doesn’t say so', { 'transfer-encoding': 'chunked' }],
  ])(
    'refuses a body over 4096 bytes without reading on, when the sender %s',
    async (_, headers) => {
      const sent = httpRequest(`${base}/v1/addresses`, {
        method: 'POST',
        headers,
      });
      sent.on('error', () => {});
      // More would follow: it never ends.
      sent.write(Buffer.alloc(5000));
      const status = await new Promise((resolve) =>
        sent.on('response', (response) => {
          response.resume();
          resolve(response.statusCode);
        }),
      );
      expect(status).toBe(413);
      await new Promise((resolve) => sent.on('close', resolve));
      expect(sent.socket?.destroyed).toBe(true);
    },
  );

  it('slows a flood to one phone down', async () => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    const request = made(endpoint, phone);
    for (let n = 1; n <= 60; n++)
      expect((await post(endpoint, request)).status, `push ${n}`).toBe(201);
    // Another address of the same phone changes nothing.
    const again = await addressOf(phone);
    const refused = await push(again, phone);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(Number(refused.headers.get('retry-after'))).toBeLessThanOrEqual(60);
    expect(apple.to(phone.deviceToken)).toHaveLength(60);

    const other = new TestPhone();
    expect((await push(await addressOf(other), other)).status).toBe(201);
    now += MINUTE;
    expect((await post(endpoint, request)).status).toBe(201);
  });

  it('writes no token and no address to its log', async () => {
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    const sealed = endpoint.split('/').at(-1)!;
    for (const answer of [
      { status: 200 },
      { status: 400, reason: 'BadDeviceToken' },
      { status: 400, reason: 'BadTopic' },
      { status: 403, reason: 'Forbidden' },
      { status: 410, reason: 'Unregistered' },
      { status: 503, reason: 'Shutdown' },
      // Anything a stranger could have written into it.
      { status: 500, reason: `\n${phone.deviceToken}` },
      'none' as const,
      'hang up' as const,
    ]) {
      apple.answer = answer;
      await push(endpoint, phone);
    }
    await push(`${endpoint}A`, phone);
    await apple.stop();
    await push(endpoint, phone);
    await apple.start();
    expect(log.length).toBeGreaterThan(3);
    for (const line of log) {
      expect(line).not.toContain('\n');
      for (const secret of [
        phone.deviceToken,
        sealed,
        sealed.slice(0, 40),
        server.publicKey,
      ])
        expect(line).not.toContain(secret);
    }
  });

  it('answers 500 when it fails itself, and tells its log where', async () => {
    const broken = createRelay(config, {
      log: (line) => log.push(line),
      now: () => {
        throw new RangeError('what the message says could be about someone');
      },
    });
    await new Promise<void>((resolve) => broken.listen(0, resolve));
    const { port } = broken.address() as AddressInfo;
    const phone = new TestPhone();
    const endpoint = await addressOf(phone);
    const { headers, body } = made(endpoint, phone);
    const response = await fetch(
      endpoint.replace(PUBLIC_URL, `http://127.0.0.1:${port}`),
      { method: 'POST', headers, body: new Uint8Array(body) },
    );
    expect(response.status).toBe(500);
    expect(log).toEqual([expect.stringMatching(/RangeError.*server\.ts:\d+/s)]);
    expect(log[0]).not.toContain('someone');
    await new Promise((resolve) => broken.close(resolve));
  });

  it('says that it is up', async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });
});

describe('appleUrl', () => {
  it('has another host for development builds, and one in place of both for tests', () => {
    expect(appleUrl(false)).toBe('https://api.push.apple.com');
    expect(appleUrl(true)).toBe('https://api.sandbox.push.apple.com');
    expect(appleUrl(false, 'http://localhost:1')).toBe('http://localhost:1');
    expect(appleUrl(true, 'http://localhost:1')).toBe('http://localhost:1');
  });
});
