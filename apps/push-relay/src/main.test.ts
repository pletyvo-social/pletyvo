import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';
import { FakeApns } from './test/fakeApns.ts';
import { TestPhone } from './test/phone.ts';

/** `pnpm start`, with only these settings. */
function start(env: Record<string, string>) {
  const child = spawn(process.execPath, ['src/main.ts'], {
    cwd: join(import.meta.dirname, '..'),
    env,
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
  return { child, ended: once(child, 'exit'), output: () => output };
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

it('names the settings it lacks, and stops', async () => {
  const relay = start({ PUBLIC_URL: 'https://push.example.org' });
  expect(await relay.ended).toEqual([1, null]);
  expect(relay.output()).toMatch(/^Invalid settings/);
  expect(relay.output()).toContain('RELAY_KEY: is required');
  // Said plainly, without where in the code.
  expect(relay.output()).not.toContain('.ts');
});

it('stops when told to, once the pushes on their way are answered', async () => {
  const apple = new FakeApns();
  await apple.start();
  const port = await freePort();
  const address = `http://127.0.0.1:${port}`;
  const relay = start({
    PUBLIC_URL: address,
    PORT: String(port),
    RELAY_KEY: randomBytes(32).toString('base64'),
    APNS_KEY: generateKeyPairSync('ec', { namedCurve: 'P-256' })
      .privateKey.export({ format: 'pem', type: 'pkcs8' })
      .toString(),
    APNS_KEY_ID: 'ABC123DEFG',
    APNS_TEAM_ID: 'DEF123GHIJ',
    APNS_URL: apple.url,
  });
  try {
    await vi.waitFor(() => expect(relay.output()).toContain('Listening'), 5000);
    const phone = new TestPhone();
    const server = generateVAPIDKeys();
    const registered = await fetch(`${address}/v1/addresses`, {
      method: 'POST',
      body: JSON.stringify({
        deviceToken: phone.deviceToken,
        serverKey: server.publicKey,
        sandbox: false,
      }),
    });
    const { endpoint } = (await registered.json()) as { endpoint: string };
    const { headers, body } = generateRequestDetails(
      { endpoint, keys: phone.keys },
      'hello',
      { vapidDetails: { ...server, subject: 'mailto:admin@example.org' } },
    );

    apple.answer = { status: 200, after: 500 };
    const answer = fetch(endpoint, {
      method: 'POST',
      headers: headers as Record<string, string>,
      body: new Uint8Array(body),
    });
    await vi.waitFor(() => expect(apple.pushes).toHaveLength(1), 5000);
    relay.child.kill('SIGTERM');
    expect((await answer).status).toBe(201);
    const answered = Date.now();
    expect(await relay.ended).toEqual([0, null]);
    // It doesn't wait for the sender to close its connection.
    expect(Date.now() - answered).toBeLessThan(1000);
  } finally {
    relay.child.kill('SIGKILL');
    await apple.stop();
  }
});
