import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Env } from '../src/config/env.schema.js';
import { SignedRequests } from '../src/federation/signed-requests.js';
import { createTestApp, type TestApp } from './support/app.js';
import { RemoteServer } from './support/remote-server.js';

/**
 * Who signed a request with a body, as the API between Pletyvo servers reads
 * it: the signature covers the body's digest, so the body is checked too.
 */
describe('Signed requests with a body (e2e)', () => {
  let t: TestApp;
  let remote: RemoteServer;
  let base: string;

  beforeAll(async () => {
    t = await createTestApp();
    remote = await RemoteServer.start();
    base = t.app.get(ConfigService<Env, true>).get('INSTANCE_URL', {
      infer: true,
    });
  });

  afterAll(async () => {
    await remote.stop();
    await t.app.close();
  });

  /** The request as Express hands it to a controller, its raw body kept. */
  const asExpress = (
    path: string,
    method: string,
    headers: Record<string, string>,
    body: string | undefined,
  ) =>
    ({
      method,
      originalUrl: path,
      headers: Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [
          name.toLowerCase(),
          value,
        ]),
      ),
      rawBody: body === undefined ? undefined : Buffer.from(body),
    }) as unknown as Request;
  const signer = (req: Request) => t.app.get(SignedRequests).signer(req);
  const path = '/group-members-api/groups/kino/join';

  it('knows who signed a POST and its body', async () => {
    const signed = await remote.signSend(`${base}${path}`, 'POST', {
      expect: 'invited',
    });
    const who = await signer(
      asExpress(path, 'POST', signed.headers, signed.body),
    );
    expect(who?.uri).toBe(remote.actorId);
  });

  it('knows nobody when the body is not the one signed', async () => {
    const signed = await remote.signSend(`${base}${path}`, 'POST', {
      expect: 'invited',
    });
    expect(
      await signer(
        asExpress(path, 'POST', signed.headers, '{"expect":"active"}'),
      ),
    ).toBeNull();
  });

  it('knows nobody when the body went missing on the way', async () => {
    const signed = await remote.signSend(`${base}${path}`, 'POST', {
      expect: 'invited',
    });
    expect(
      await signer(asExpress(path, 'POST', signed.headers, undefined)),
    ).toBeNull();
  });

  it('knows who signed a body-less PUT or DELETE', async () => {
    for (const method of ['PUT', 'DELETE'] as const) {
      const signed = await remote.signSend(`${base}${path}`, method);
      const who = await signer(
        asExpress(path, method, signed.headers, undefined),
      );
      expect(who?.uri).toBe(remote.actorId);
    }
  });

  it('knows nobody for a request signed for another address', async () => {
    const signed = await remote.signSend(`${base}/elsewhere`, 'POST', {});
    expect(
      await signer(asExpress(path, 'POST', signed.headers, '{}')),
    ).toBeNull();
  });
});
