import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Clock } from '../common/clock.js';
import type { FederationSettings } from './federation.service.js';
import { GroupPeers } from './group-peers.js';

/** What the other server's NodeInfo document says, per test. */
let nodeInfo: unknown;
/** What its `/.well-known/nodeinfo` links to, per test (`{origin}` is filled in). */
let link: string;
/** How its discovery document answers: normally, or with another status. */
let discovery: number | 'redirect' | 'slow' | 'cut';
const asked: string[] = [];

describe('GroupPeers.supports', () => {
  let server: Server;
  let host: string;
  let now = 0;
  const clock = { now: () => now } as Clock;
  const dev: FederationSettings = {
    allowPrivateAddress: true,
    allowInsecure: true,
    httpLookup: true,
  };
  const peers = (settings: Partial<FederationSettings> = {}) =>
    new GroupPeers({ ...dev, ...settings }, clock);
  const pletyvo = (metadata: unknown) => ({
    version: '2.1',
    software: { name: 'pletyvo', version: '1.0.0' },
    protocols: ['activitypub'],
    metadata,
  });

  beforeAll(async () => {
    server = createServer((req, res) => {
      asked.push(req.url!);
      if (req.url === '/.well-known/nodeinfo') {
        if (discovery === 'slow') return;
        if (discovery === 'cut') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.write('{"links": [');
          return void setTimeout(() => res.destroy(), 50);
        }
        if (discovery === 'redirect') {
          return void res.writeHead(302, { Location: '/elsewhere' }).end();
        }
        if (discovery !== 200) return void res.writeHead(discovery).end();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return void res.end(
          JSON.stringify({
            links: [
              {
                rel: 'http://nodeinfo.diaspora.software/ns/schema/2.1',
                href: link.replace('{origin}', `http://${host}`),
              },
            ],
          }),
        );
      }
      if (req.url === '/nodeinfo/2.1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return void res.end(JSON.stringify(nodeInfo));
      }
      if (req.url === '/huge') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return void res.end(`{"x":"${'a'.repeat(100_000)}"}`);
      }
      res.writeHead(404).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    now = 0;
    asked.length = 0;
    discovery = 200;
    link = '{origin}/nodeinfo/2.1';
    nodeInfo = pletyvo({ pletyvo: { groupMembers: 1 } });
  });

  it('says yes for a Pletyvo server that takes group members', async () => {
    expect(await peers().supports(host)).toBe(true);
    expect(asked).toEqual(['/.well-known/nodeinfo', '/nodeinfo/2.1']);
  });

  it('takes a later version of the flag', async () => {
    nodeInfo = pletyvo({ pletyvo: { groupMembers: 2 } });
    expect(await peers().supports(host)).toBe(true);
  });

  it.each([
    [
      'Mastodon',
      {
        software: { name: 'mastodon', version: '4.3.0' },
        metadata: { pletyvo: { groupMembers: 1 } },
      },
    ],
    ['an older Pletyvo', pletyvo({ nodeName: 'Old' })],
    ['a flag it can’t read', pletyvo({ pletyvo: { groupMembers: 'yes' } })],
    ['no document at all', 'not json'],
  ])('says no for %s', async (_name, info) => {
    nodeInfo = info;
    expect(await peers().supports(host)).toBe(false);
  });

  it.each([
    ['answers no NodeInfo', 404],
    ['redirects', 'redirect'],
  ] as const)('says no for a server that %s', async (_name, how) => {
    discovery = how;
    expect(await peers().supports(host)).toBe(false);
    expect(asked).toEqual(['/.well-known/nodeinfo']);
  });

  it('follows no link to another server', async () => {
    link = 'http://elsewhere.example/nodeinfo/2.1';
    expect(await peers().supports(host)).toBe(false);
    expect(asked).toEqual(['/.well-known/nodeinfo']);
  });

  it('reads no more than a NodeInfo document needs', async () => {
    link = '{origin}/huge';
    expect(await peers().supports(host)).toBe(false);
  });

  it('gives up on a server that does not answer in time', async () => {
    discovery = 'slow';
    const started = Date.now();
    expect(await peers().supports(host)).toBe(false);
    expect(Date.now() - started).toBeLessThan(7_000);
  }, 10_000);

  it('asks nothing of a private address, or over plain http, unless the federation allows it', async () => {
    expect(await peers({ allowPrivateAddress: false }).supports(host)).toBe(
      false,
    );
    expect(
      await peers({ allowInsecure: false, httpLookup: false }).supports(host),
    ).toBe(false);
    expect(asked).toEqual([]);
  });

  it('remembers a yes for an hour, a no for five minutes', async () => {
    const asking = peers();
    await asking.supports(host);
    now += 59 * 60_000;
    expect(await asking.supports(host.toUpperCase())).toBe(true);
    expect(asked).toHaveLength(2);
    now += 2 * 60_000;
    await asking.supports(host);
    expect(asked).toHaveLength(4);

    nodeInfo = pletyvo({});
    now += 61 * 60_000;
    expect(await asking.supports(host)).toBe(false);
    now += 4 * 60_000;
    expect(await asking.supports(host)).toBe(false);
    expect(asked).toHaveLength(6);
    nodeInfo = pletyvo({ pletyvo: { groupMembers: 1 } });
    now += 2 * 60_000;
    expect(await asking.supports(host)).toBe(true);
    expect(asked).toHaveLength(8);
  });

  describe('profiles', () => {
    it('says yes for a server with profiles: 1', async () => {
      nodeInfo = pletyvo({ pletyvo: { groupMembers: 1, profiles: 1 } });
      expect(await peers().supports(host, 'profiles')).toBe(true);
    });

    it('says no for a server with groupMembers only', async () => {
      const asking = peers();
      expect(await asking.supports(host, 'profiles')).toBe(false);
      expect(await asking.status(host, 'profiles')).toBe('no');
      expect(await asking.supports(host)).toBe(true);
    });

    it('answers both capabilities from one NodeInfo read', async () => {
      nodeInfo = pletyvo({ pletyvo: { groupMembers: 1, profiles: 1 } });
      const asking = peers();
      expect(await asking.supports(host)).toBe(true);
      expect(await asking.supports(host, 'profiles')).toBe(true);
      expect(asked).toHaveLength(2);
    });
  });

  it('asks once for many questions at the same time', async () => {
    const asking = peers();
    expect(
      await Promise.all([asking.supports(host), asking.supports(host)]),
    ).toEqual([true, true]);
    expect(asked).toHaveLength(2);
  });

  describe('status', () => {
    it('tells a server that says no from one that is silent', async () => {
      expect(await peers().status(host)).toBe('yes');
      nodeInfo = pletyvo({});
      expect(await peers().status(host)).toBe('no');
      discovery = 'slow';
      expect(await peers().status(host)).toBe('unknown');
    }, 15_000);

    it.each([429, 500, 502, 503])(
      'says unknown for a server that answers %i for now',
      async (status) => {
        discovery = status;
        expect(await peers().status(host)).toBe('unknown');
      },
    );

    it('says unknown for a server whose answer breaks off', async () => {
      discovery = 'cut';
      expect(await peers().status(host)).toBe('unknown');
    });

    it('says no for a server whose NodeInfo is gone', async () => {
      discovery = 410;
      expect(await peers().status(host)).toBe('no');
    });

    it('never remembers silence as a no: the next question asks again', async () => {
      const asking = peers();
      discovery = 'slow';
      expect(await asking.status(host)).toBe('unknown');
      discovery = 200;
      now += 60_000;
      expect(await asking.status(host)).toBe('yes');
    }, 15_000);

    it('says unknown for a server that refuses connections', async () => {
      const asking = peers();
      expect(await asking.status('127.0.0.1:1')).toBe('unknown');
      expect(await asking.status('127.0.0.1:1')).toBe('unknown');
    });

    it('cached() never waits: null until the answer is in, which it asks for once', async () => {
      nodeInfo = pletyvo({ pletyvo: { groupMembers: 1, profiles: 1 } });
      const asking = peers();
      expect(asking.cached(host, 'profiles')).toBeNull();
      expect(asking.cached(host, 'profiles')).toBeNull();
      // The lookup it started, shared with a question that waits.
      expect(await asking.status(host, 'profiles')).toBe('yes');
      expect(asked).toHaveLength(2);
      expect(asking.cached(host, 'profiles')).toBe('yes');
      expect(asking.cached(host)).toBe('yes');
      // Out of date: null again, and asked again in the background.
      now += 61 * 60_000;
      nodeInfo = pletyvo({});
      expect(asking.cached(host, 'profiles')).toBeNull();
      expect(await asking.status(host, 'profiles')).toBe('no');
      expect(asking.cached(host, 'profiles')).toBe('no');
      expect(asked).toHaveLength(4);
    });

    it('keeps at most a thousand servers in mind', async () => {
      const asking = peers({ allowPrivateAddress: false });
      for (let i = 0; i < 1100; i++)
        await asking.supports(`127.0.0.${(i % 250) + 1}:${1000 + i}`);
      expect(asking.remembered()).toBeLessThanOrEqual(1000);
    });
  });
});
