import { Logger } from '@nestjs/common';
import { OutboxPublishTimeoutError } from '@nestjs/outbox';
import type { OutboxHandlerContext } from '@nestjs/outbox';
import { FetchError } from '@fedify/fedify';
import type { Activity, Recipient } from '@fedify/vocab';
import type { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import type { FederationService } from './federation.service.js';
import { FederationHandOffs, HandOffError } from './hand-offs.js';

const logger = new Logger('Federation');
const activity = {} as Activity;
const to = { id: null, inboxId: null };

/**
 * Hand-offs on a Fedify context whose sendActivity() notes each send as it
 * starts (`started`) and as it reaches the queue (`done`); `held` sends
 * wait until released.
 */
function setUp(blockedHosts: string[] = []) {
  const log: string[] = [];
  const held = new Map<string, () => void>();
  const ctx = {
    sendActivity: vi.fn(
      async (sender: { identifier: string }, _to: unknown, _a: Activity) => {
        const name = sender.identifier;
        log.push(`${name} started`);
        if (name.startsWith('held'))
          await new Promise<void>((release) => held.set(name, release));
        log.push(`${name} done`);
      },
    ),
  };
  const blocks = {
    isBlocked: (host: string) => Promise.resolve(blockedHosts.includes(host)),
  } as FederationBlocks;
  const handOffs = new FederationHandOffs(
    { context: () => ctx } as unknown as FederationService,
    blocks,
  );
  return { handOffs, ctx, log, held };
}

/** A try of the message `id` with `key`, and what makes it run out of time. */
function attempt(id: string, key: string | null) {
  const timer = new AbortController();
  const context = {
    message: { id, key },
    signal: timer.signal,
  } as unknown as OutboxHandlerContext;
  const runOut = () => timer.abort(new OutboxPublishTimeoutError(10_000));
  return { context, runOut };
}

const settled = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    () => 'rejected',
  );

describe('FederationHandOffs', () => {
  afterEach(() => vi.restoreAllMocks());

  describe('to blocked servers', () => {
    const recipient = (inbox: string, sharedInbox?: string): Recipient => ({
      id: new URL(inbox.replace(/\/inbox$/, '')),
      inboxId: new URL(inbox),
      endpoints: sharedInbox ? { sharedInbox: new URL(sharedInbox) } : null,
    });
    const sendTo = (handOffs: FederationHandOffs, recipients: Recipient[]) =>
      handOffs.run(attempt('m', 'k').context, logger, 'Sending failed', (h) =>
        h.send({ identifier: 'a' }, recipients, activity),
      );

    it('sends only to recipients whose inbox and shared inbox are allowed', async () => {
      const { handOffs, ctx } = setUp(['blocked.example']);
      const allowed = recipient('https://ok.example/u/inbox');
      await sendTo(handOffs, [
        recipient('https://blocked.example/u/inbox'),
        recipient(
          'https://ok.example/v/inbox',
          'https://blocked.example/inbox',
        ),
        allowed,
      ]);
      expect(ctx.sendActivity).toHaveBeenCalledOnce();
      expect(ctx.sendActivity.mock.calls[0][1]).toEqual([allowed]);
    });

    it('sends nothing to someone on a blocked server whose inbox is elsewhere', async () => {
      const { handOffs, ctx } = setUp(['blocked.example']);
      const allowed = recipient('https://ok.example/u/inbox');
      await sendTo(handOffs, [
        { ...allowed, id: new URL('https://blocked.example/u') },
        allowed,
      ]);
      expect(ctx.sendActivity.mock.calls[0][1]).toEqual([allowed]);
    });

    it('sends nothing, and fails nothing, when every recipient is blocked', async () => {
      const { handOffs, ctx } = setUp(['blocked.example']);
      await expect(
        sendTo(handOffs, [recipient('https://blocked.example/u/inbox')]),
      ).resolves.toBeUndefined();
      expect(ctx.sendActivity).not.toHaveBeenCalled();
    });
  });

  it('logs and throws a failure by its kind alone, never what it names', async () => {
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const { handOffs } = setUp();
    const url = 'https://remote.example/inbox';
    const failed = handOffs.run(
      attempt('m1', 'k').context,
      logger,
      'Sending it failed',
      () =>
        Promise.reject(
          new FetchError(
            url,
            `HTTP 503: ${url}`,
            new Response(null, { status: 503 }),
          ),
        ),
    );
    await expect(failed).rejects.toEqual(
      new HandOffError('Sending it failed: FetchError, HTTP 503'),
    );
    expect(logged).toHaveBeenCalledOnce();
    expect(logged.mock.calls.flat().join('\n')).not.toContain('remote.example');
  });

  it('sends nothing once the try is out of time, and logs nothing of it', async () => {
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const { handOffs, ctx } = setUp();
    const { context, runOut } = attempt('m1', 'k');
    let reached!: () => void;
    const slowRead = new Promise<void>((resolve) => (reached = resolve));
    const running = handOffs.run(context, logger, 'It failed', async (h) => {
      await h.send({ identifier: 'first' }, to, activity);
      // Something slow before the second send: the try runs out meanwhile.
      await slowRead;
      await h.send({ identifier: 'second' }, to, activity);
    });
    await vi.waitFor(() => expect(ctx.sendActivity).toHaveBeenCalledOnce());
    runOut();
    reached();
    await expect(running).rejects.toBeInstanceOf(OutboxPublishTimeoutError);
    expect(ctx.sendActivity).toHaveBeenCalledOnce();
    expect(logged).not.toHaveBeenCalled();
  });

  it('waits for a send of the same key still under way from a try out of time', async () => {
    const { handOffs, log, held } = setUp();
    const first = attempt('m1', 'post:p1');
    const stuck = handOffs.run(first.context, logger, 'It failed', (h) =>
      h.send({ identifier: 'held-1' }, to, activity),
    );
    await vi.waitFor(() => expect(held.has('held-1')).toBe(true));
    // The relay stops waiting for it, and moves on to the next try (or to
    // the next message of the key).
    first.runOut();
    const next = handOffs.run(
      attempt('m1', 'post:p1').context,
      logger,
      'It failed',
      (h) => h.send({ identifier: 'retry' }, to, activity),
    );
    // Another key goes meanwhile.
    await handOffs.run(attempt('m2', 'post:p2').context, logger, 'x', (h) =>
      h.send({ identifier: 'other' }, to, activity),
    );
    expect(log).toEqual(['held-1 started', 'other started', 'other done']);

    held.get('held-1')!();
    await next;
    expect(await settled(stuck)).toBe('resolved');
    expect(log).toEqual([
      'held-1 started',
      'other started',
      'other done',
      'held-1 done',
      'retry started',
      'retry done',
    ]);
  });

  it('sends nothing from a try that ran out of time while it waited its turn', async () => {
    const { handOffs, log, held } = setUp();
    const stuck = handOffs.run(
      attempt('m1', 'k').context,
      logger,
      'It failed',
      (h) => h.send({ identifier: 'held-1' }, to, activity),
    );
    await vi.waitFor(() => expect(held.has('held-1')).toBe(true));
    const waiting = attempt('m1', 'k');
    const next = handOffs.run(waiting.context, logger, 'It failed', (h) =>
      h.send({ identifier: 'retry' }, to, activity),
    );
    waiting.runOut();
    held.get('held-1')!();
    await stuck;
    await expect(next).rejects.toBeInstanceOf(OutboxPublishTimeoutError);
    expect(log).toEqual(['held-1 started', 'held-1 done']);
  });
});
