import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { Actor } from '../actors/actor.entity.js';
import type { Conversation } from '../conversations/conversation.entity.js';
import type {
  ConversationsService,
  ReceiveInput,
} from '../conversations/conversations.service.js';
import type { CatchUpPage } from '../federation/e2ee-federation.schemas.js';
import type { RemoteE2ee } from '../federation/remote-e2ee.js';
import type { RemoteMessages } from '../federation/remote-messages.js';
import { CatchUp } from './catch-up.js';
import type { MessagePeople } from './message-people.js';

type Item = CatchUpPage['items'][number];

const ORIGIN = 'https://remote.example';
const local = { id: 'local', uri: 'https://here.example/users/a' } as Actor;
const remote = {
  id: 'remote',
  uri: `${ORIGIN}/users/b`,
  domain: 'remote.example',
} as Actor;
const conversation = { id: 'conversation' } as Conversation;

const item = (cursor: string, more: Partial<Item> = {}): Item => ({
  cursor,
  uri: `${ORIGIN}/e2ee/messages/${cursor}`,
  clientId: randomUUID(),
  keyId: 'key-1',
  ciphertext: Buffer.alloc(284, 7).toString('base64url'),
  attachments: [],
  deleted: false,
  ...more,
});

/**
 * A catch-up over another server's outbox, which answers `pages` in turn
 * (a function is called, to fail), with what the run calls kept in order.
 */
function setUp(
  pages: (Partial<CatchUpPage> | null | (() => never))[],
  {
    begun = { cursor: null as string | null, discard: false } as {
      cursor: string | null;
      discard: boolean;
    } | null,
    reaches = true,
    moves = (): boolean => true,
    here = [] as string[],
  } = {},
) {
  const asked: (string | null)[] = [];
  const received: ReceiveInput[] = [];
  const removed: string[] = [];
  const moved: object[] = [];
  const keys: string[] = [];
  const adopted: object[] = [];
  let accepted = 0;
  const conversations = {
    beginCatchUp: async () => begun,
    moveCatchUp: async (_id: string, _actorId: string, move: object) => {
      moved.push(move);
      return moves();
    },
    receive: async (input: ReceiveInput) => {
      received.push(input);
      return { outcome: 'stored' };
    },
    removeRemote: async (uri: string) => {
      removed.push(uri);
      return true;
    },
    acceptedByOther: async () => {
      accepted += 1;
      return true;
    },
    adoptRetention: async (_id: string, told: object) => {
      adopted.push(told);
      return true;
    },
    key: async (keyId: string) => (here.includes(keyId) ? {} : null),
  } as unknown as ConversationsService;
  const outbox = {
    sentTo: async (_as: Actor, _from: Actor, after: string | null) => {
      asked.push(after);
      const page = asked.length <= pages.length ? pages[asked.length - 1] : {};
      if (typeof page === 'function') return page();
      return page && { v: 1, accepted: false, items: [], next: null, ...page };
    },
  } as unknown as RemoteE2ee;
  const messages = {
    fetchKey: async (_c: Conversation, _l: Actor, _r: Actor, keyId: string) => {
      keys.push(keyId);
      return true;
    },
  } as unknown as RemoteMessages;
  const people = { reaches: async () => reaches } as unknown as MessagePeople;
  return {
    catchUp: new CatchUp(conversations, outbox, messages, people),
    asked,
    received,
    removed,
    moved,
    keys,
    adopted,
    accepted: () => accepted,
  };
}

/** Pages that never end: each names the next. */
const endless = (count: number) =>
  Array.from({ length: count }, (_, page) => ({
    items: [item(`m${page}`)],
    next: `p${page + 1}`,
  }));

describe('CatchUp', () => {
  it('stores what a page lists, fetches each new chat key once, and keeps the cursor of the last message', async () => {
    const run = setUp(
      [
        {
          items: [
            item('m1'),
            item('m2', { keyId: 'key-2' }),
            item('m3'),
            item('m4', { keyId: 'key-here' }),
          ],
          next: null,
        },
      ],
      { here: ['key-here'] },
    );

    await run.catchUp.run(conversation, local, remote);

    expect(run.asked).toEqual([null]);
    expect(run.received.map((input) => input.uri)).toEqual(
      ['m1', 'm2', 'm3', 'm4'].map((id) => `${ORIGIN}/e2ee/messages/${id}`),
    );
    expect(run.received[0]).toMatchObject({
      recipient: local,
      sender: remote,
      keyId: 'key-1',
      attachments: [],
    });
    expect(run.received[0].ciphertext.equals(Buffer.alloc(284, 7))).toBe(true);
    expect(run.keys).toEqual(['key-1', 'key-2']);
    expect(run.moved).toEqual([
      { from: null, to: 'm4', discard: false, finished: true },
    ]);
  });

  it('passes on the retention a message set', async () => {
    const run = setUp([
      { items: [item('m1', { retention: '7d' }), item('m2')], next: null },
    ]);
    await run.catchUp.run(conversation, local, remote);
    expect(run.received.map((input) => input.retentionMinutes)).toEqual([
      10_080,
      undefined,
    ]);
  });

  it('skips a retention it can’t read, and still takes the message', async () => {
    const run = setUp([
      { items: [item('m1', { retention: '2h' })], next: null },
    ]);
    await run.catchUp.run(conversation, local, remote);
    expect(run.received).toHaveLength(1);
    expect(run.received[0].retentionMinutes).toBeUndefined();
  });

  it('takes the chat’s retention a page tells, before what the page brings', async () => {
    const run = setUp([
      {
        items: [],
        chatRetention: { value: '1d', chosenAt: '2026-12-18T10:00:00.000Z' },
        next: null,
      },
      // One it can't read is skipped.
    ]);
    await run.catchUp.run(conversation, local, remote);
    expect(run.adopted).toEqual([
      { minutes: 1440, chosenAt: new Date('2026-12-18T10:00:00.000Z') },
    ]);

    const unread = setUp([
      {
        items: [item('m1')],
        chatRetention: { value: '2h', chosenAt: '2026-12-18T10:00:00.000Z' },
        next: null,
      },
    ]);
    await unread.catchUp.run(conversation, local, remote);
    expect(unread.adopted).toEqual([]);
    expect(unread.received).toHaveLength(1);
  });

  it('goes on from the cursor it was left at, page after page, five pages a run', async () => {
    const run = setUp(endless(9), { begun: { cursor: 'c', discard: false } });

    await run.catchUp.run(conversation, local, remote);

    expect(run.asked).toEqual(['c', 'p1', 'p2', 'p3', 'p4']);
    expect(run.moved).toEqual(
      ['c', 'p1', 'p2', 'p3', 'p4'].map((from, page) => ({
        from,
        to: `p${page + 1}`,
        discard: false,
        finished: false,
      })),
    );
    // One key for them all: asked for once.
    expect(run.keys).toEqual(['key-1']);
  });

  it('only moves past what was sent when told to, twenty pages a run, and ends that at the end', async () => {
    const long = setUp(endless(30), { begun: { cursor: null, discard: true } });
    await long.catchUp.run(conversation, local, remote);
    expect(long.asked).toHaveLength(20);
    expect(long.moved).toHaveLength(20);
    expect(long.moved.at(-1)).toEqual({
      from: 'p19',
      to: 'p20',
      discard: true,
      finished: false,
    });

    const short = setUp(
      [
        { items: [item('m1'), item('m2', { deleted: true })], next: 'p1' },
        { items: [], next: null },
      ],
      { begun: { cursor: 'c', discard: true } },
    );
    await short.catchUp.run(conversation, local, remote);
    expect(short.moved).toEqual([
      { from: 'c', to: 'p1', discard: true, finished: false },
      { from: 'p1', to: 'p1', discard: true, finished: true },
    ]);

    for (const run of [long, short]) {
      expect(run.received).toEqual([]);
      expect(run.removed).toEqual([]);
      expect(run.keys).toEqual([]);
    }
  });

  it('empties a message the outbox lists as deleted, and takes none from another server`s address', async () => {
    const run = setUp([
      {
        items: [
          item('m1', { deleted: true, ciphertext: null }),
          item('m2', { uri: 'https://other.example/e2ee/messages/m2' }),
          item('m3', {
            uri: 'https://other.example/e2ee/messages/m3',
            deleted: true,
            ciphertext: null,
          }),
        ],
        next: null,
      },
    ]);

    await run.catchUp.run(conversation, local, remote);

    expect(run.removed).toEqual([`${ORIGIN}/e2ee/messages/m1`]);
    expect(run.received).toEqual([]);
    expect(run.keys).toEqual([]);
    expect(run.moved).toEqual([
      { from: null, to: 'm3', discard: false, finished: true },
    ]);
  });

  it('accepts the person`s request when the outbox says it was accepted there', async () => {
    const waiting = setUp([{ accepted: false }]);
    await waiting.catchUp.run(conversation, local, remote);
    expect(waiting.accepted()).toBe(0);

    const accepted = setUp([{ accepted: true }]);
    await accepted.catchUp.run(conversation, local, remote);
    expect(accepted.accepted()).toBe(1);
    // Nothing to move the cursor to: it stays.
    expect(accepted.moved).toEqual([
      { from: null, to: null, discard: false, finished: true },
    ]);
  });

  it('stops when the cursor was moved by something else', async () => {
    const run = setUp(endless(3), { moves: () => false });

    await run.catchUp.run(conversation, local, remote);

    expect(run.asked).toEqual([null]);
  });

  it('stops, and throws nothing, when their server fails or has no outbox for who asks', async () => {
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const failing = setUp([
      { items: [item('m1')], next: 'p1' },
      () => {
        throw new Error('unreachable');
      },
    ]);
    await expect(
      failing.catchUp.run(conversation, local, remote),
    ).resolves.toBeUndefined();
    expect(failing.asked).toEqual([null, 'p1']);
    expect(failing.moved).toHaveLength(1);
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();

    const none = setUp([null]);
    await none.catchUp.run(conversation, local, remote);
    expect(none.asked).toEqual([null]);
    expect(none.moved).toEqual([]);
  });

  it('asks nothing when it is not the conversation`s turn, or other servers cannot see who asks', async () => {
    const early = setUp([], { begun: null });
    await early.catchUp.run(conversation, local, remote);
    expect(early.asked).toEqual([]);

    const hidden = setUp([], { reaches: false });
    await hidden.catchUp.run(conversation, local, remote);
    expect(hidden.asked).toEqual([]);

    const here = setUp([]);
    const neighbour = { id: 'c', uri: remote.uri, domain: null } as Actor;
    await here.catchUp.run(conversation, local, neighbour);
    expect(here.asked).toEqual([]);
  });
});
