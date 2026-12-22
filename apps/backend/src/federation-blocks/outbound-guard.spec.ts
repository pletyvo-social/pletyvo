import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Agent } from 'undici';
import { BlockedHostError, installOutboundGuard } from './outbound-guard.js';

/** A server that answers 200, or a redirect to `location`, and counts requests. */
async function serve(host: string | undefined, location?: () => string) {
  const server: Server & { hits?: number } = createServer((_req, res) => {
    server.hits = (server.hits ?? 0) + 1;
    if (location) res.writeHead(302, { Location: location() }).end();
    else res.writeHead(200).end('ok');
  });
  server.listen(0, host);
  await once(server, 'listening');
  return {
    server,
    port: (server.address() as AddressInfo).port,
    hits: () => server.hits ?? 0,
  };
}

describe('installOutboundGuard', () => {
  let allowed: Awaited<ReturnType<typeof serve>>;
  let blocked: Awaited<ReturnType<typeof serve>>;
  let redirect: Awaited<ReturnType<typeof serve>>;
  let uninstall: (() => void) | undefined;
  /** The blocked server, fetched by name; the others by address. */
  const blockedUrl = () => `http://localhost:${blocked.port}/`;

  beforeAll(async () => {
    allowed = await serve('127.0.0.1');
    blocked = await serve(undefined);
    redirect = await serve('127.0.0.1', blockedUrl);
  });

  afterEach(() => uninstall?.());

  afterAll(() => {
    for (const { server } of [allowed, blocked, redirect]) server.close();
  });

  const isLocalhost = (host: string) => Promise.resolve(host === 'localhost');

  it('lets a fetch to an allowed host through', async () => {
    uninstall = installOutboundGuard(isLocalhost);
    const res = await fetch(`http://127.0.0.1:${allowed.port}/`);
    expect(res.status).toBe(200);
  });

  it('fails a fetch to a blocked host before it connects', async () => {
    uninstall = installOutboundGuard(isLocalhost);
    const before = blocked.hits();
    const error = await fetch(blockedUrl()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).cause).toBeInstanceOf(BlockedHostError);
    expect(blocked.hits()).toBe(before);
  });

  it('fails a fetch with a dispatcher of its own to a blocked host, as Fedify sends them', async () => {
    // Fedify's public fetch pins addresses with an Agent of its own, passed
    // to the global fetch(): the global dispatcher never sees the request.
    uninstall = installOutboundGuard(isLocalhost);
    const before = blocked.hits();
    const agent = new Agent();
    try {
      const error = await fetch(blockedUrl(), {
        dispatcher: agent,
      } as RequestInit).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TypeError);
      expect((error as TypeError).cause).toBeInstanceOf(BlockedHostError);
      expect(blocked.hits()).toBe(before);
      const ok = await fetch(`http://127.0.0.1:${allowed.port}/`, {
        dispatcher: agent,
      } as RequestInit);
      expect(ok.status).toBe(200);
    } finally {
      await agent.close();
    }
  });

  it('fails a redirect to a blocked host', async () => {
    uninstall = installOutboundGuard(isLocalhost);
    const before = blocked.hits();
    const error = await fetch(`http://127.0.0.1:${redirect.port}/`).catch(
      (e: unknown) => e,
    );
    expect((error as TypeError).cause).toBeInstanceOf(BlockedHostError);
    expect(blocked.hits()).toBe(before);
  });

  it('checks nothing once uninstalled', async () => {
    installOutboundGuard(isLocalhost)();
    const res = await fetch(blockedUrl());
    expect(res.status).toBe(200);
  });

  it('asks the checker installed last, once per fetch', async () => {
    const first = vi.fn(isLocalhost);
    const uninstallFirst = installOutboundGuard(first);
    const second = vi.fn(() => Promise.resolve(false));
    uninstall = installOutboundGuard(second);
    const res = await fetch(blockedUrl());
    expect(res.status).toBe(200);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    // The one before can't take away the one installed after it.
    uninstallFirst();
    await fetch(blockedUrl());
    expect(second).toHaveBeenCalledTimes(2);
  });

  it('fails a fetch when the check fails', async () => {
    uninstall = installOutboundGuard(() =>
      Promise.reject(new Error('no answer')),
    );
    const error = await fetch(`http://127.0.0.1:${allowed.port}/`).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(TypeError);
    const agent = new Agent();
    try {
      const own = await fetch(`http://127.0.0.1:${allowed.port}/`, {
        dispatcher: agent,
      } as RequestInit).catch((e: unknown) => e);
      expect(own).toBeInstanceOf(TypeError);
    } finally {
      await agent.close();
    }
  });
});
