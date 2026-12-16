import {
  accountRecordToJson,
  buildAccountRecord,
  createChatKey,
  deriveAccountKeys,
  envelopeToJson,
  generateRootSecret,
} from '@pletyvo/e2ee';
import type { Actor } from '../actors/actor.entity.js';
import { FILE_MAGIC_HEX } from '../e2ee/e2ee-sizes.js';
import { RemoteE2ee } from './remote-e2ee.js';
import type { SignedFetch } from './signed-fetch.js';

const alice = { id: 'a', uri: 'https://here.example/users/alice' } as Actor;
const bob = {
  id: 'b',
  uri: 'https://there.example/users/bob',
  username: 'bob',
  domain: 'there.example',
} as Actor;
const keyId = '0193e1c0-0000-7000-8000-00000000000a';
const fileId = '0193e1c0-0000-7000-8000-00000000000b';

const keysOf = (actor: Actor, keyVersion = 1) => {
  const keys = deriveAccountKeys(generateRootSecret());
  return {
    holder: { actor: actor.uri, keyVersion, keys },
    record: buildAccountRecord(keys, actor.uri, keyVersion),
  };
};
const json = (value: unknown) => Buffer.from(JSON.stringify(value));

describe('RemoteE2ee', () => {
  /** What the other server answers the next request. */
  let answer: { status: number; body: Buffer } | Error;
  /** The requests made of it. */
  const calls: Parameters<SignedFetch['get']>[] = [];
  const get: SignedFetch['get'] = (...call) => {
    calls.push(call);
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(answer);
  };
  const remote = new RemoteE2ee({ get } as unknown as SignedFetch);
  const answers = (status: number, body: Buffer = Buffer.alloc(0)) => {
    answer = { status, body };
  };
  /** Where the last request went, who signed it, and how. */
  const asked = () => {
    const [as, url, options] = calls.at(-1)!;
    return { as, url: url.href, ...options };
  };
  const unreachable = { errorCode: 'SERVER_UNREACHABLE', status: 502 };

  beforeEach(() => {
    calls.length = 0;
  });

  describe('a key record', () => {
    const theirs = keysOf(bob).record;

    it('is asked at the address their server has for it, as the local person', async () => {
      answers(200, json(accountRecordToJson(theirs)));

      const record = await remote.keyRecord(alice, bob);

      expect(record).toMatchObject({ v: 1, actor: bob.uri, keyVersion: 1 });
      expect(record?.signingKey).toEqual(Buffer.from(theirs.signingKey));
      expect(asked()).toMatchObject({
        as: alice,
        url: 'https://there.example/e2ee/keys/bob',
        accept: 'application/json',
      });
    });

    it('of one version is asked by that version, and must be of it', async () => {
      answers(200, json(accountRecordToJson(theirs)));

      expect(await remote.keyRecord(alice, bob, 1)).not.toBeNull();
      expect(asked().url).toBe('https://there.example/e2ee/keys/bob?version=1');
      expect(await remote.keyRecord(alice, bob, 2)).toBeNull();
    });

    it('is none when their server has none, or answers something else', async () => {
      answers(404);
      expect(await remote.keyRecord(alice, bob)).toBeNull();
      answers(200, Buffer.from('<html>Welcome</html>'));
      expect(await remote.keyRecord(alice, bob)).toBeNull();
      answers(200, json({ ...accountRecordToJson(theirs), signature: 'AA' }));
      expect(await remote.keyRecord(alice, bob)).toBeNull();
      // A record of someone else is not theirs, whoever signed it.
      answers(200, json(accountRecordToJson(keysOf(alice).record)));
      expect(await remote.keyRecord(alice, bob)).toBeNull();
    });

    it('is not known when their server fails or cannot be reached', async () => {
      answers(503);
      await expect(remote.keyRecord(alice, bob)).rejects.toMatchObject(
        unreachable,
      );
      answers(302);
      await expect(remote.keyRecord(alice, bob)).rejects.toMatchObject(
        unreachable,
      );
      answer = new DOMException('The operation timed out', 'TimeoutError');
      await expect(remote.keyRecord(alice, bob)).rejects.toMatchObject(
        unreachable,
      );
    });

    it('is none for someone with no name to ask by, and nothing is asked', async () => {
      const nameless = { id: 'c', uri: bob.uri, username: null } as Actor;

      expect(await remote.keyRecord(alice, nameless)).toBeNull();
      expect(calls).toEqual([]);
    });
  });

  describe('a chat key', () => {
    it('is asked by its id, and is the envelope with that id', async () => {
      const [a, b] = [keysOf(alice), keysOf(bob)];
      const { envelope } = await createChatKey({
        creator: b.holder,
        members: [a.record, b.record],
      });
      answers(200, json(envelopeToJson(envelope)));

      expect(await remote.chatKey(alice, bob, envelope.keyId)).toEqual(
        envelopeToJson(envelope),
      );
      expect(asked().url).toBe(
        `https://there.example/e2ee/chat-keys/${envelope.keyId}`,
      );
      // Another key than the one asked for is not it.
      expect(await remote.chatKey(alice, bob, keyId)).toBeNull();
      answers(404);
      expect(await remote.chatKey(alice, bob, envelope.keyId)).toBeNull();
      answers(500);
      await expect(
        remote.chatKey(alice, bob, envelope.keyId),
      ).rejects.toMatchObject(unreachable);
    });
  });

  describe('what they sent', () => {
    const item = {
      cursor: '0193e1c0-0000-7000-8000-00000000000c',
      uri: 'https://there.example/e2ee/messages/0193e1c0-0000-7000-8000-00000000000c',
      clientId: '0193e1c0-0000-7000-8000-00000000000d',
      keyId,
      ciphertext: Buffer.alloc(256 + 28, 3).toString('base64url'),
      attachments: [{ id: fileId, size: 1024 }],
      deleted: false,
    };
    const page = { v: 1, accepted: true, items: [item], next: item.cursor };

    it('is asked of their outbox in pages, from where the last one ended', async () => {
      answers(200, json(page));

      expect(await remote.sentTo(alice, bob, null, 50)).toEqual(page);
      expect(asked().url).toBe(
        'https://there.example/e2ee/outbox/bob?limit=50',
      );
      await remote.sentTo(alice, bob, item.cursor, 100);
      expect(asked().url).toBe(
        `https://there.example/e2ee/outbox/bob?limit=100&after=${item.cursor}`,
      );
    });

    it('a page is given the time the most it may hold takes on a slow link', async () => {
      answers(200, json(page));

      await remote.sentTo(alice, bob, null, 100);

      const { maxBytes, timeoutMs } = asked();
      expect(timeoutMs).toBeGreaterThanOrEqual(5_000 + maxBytes / 250);
    });

    it('is nothing when their server has no conversation for who asks, or answers something else', async () => {
      answers(404);
      expect(await remote.sentTo(alice, bob, null, 100)).toBeNull();
      answers(200, json({ ...page, items: [{ ...item, deleted: true }] }));
      expect(await remote.sentTo(alice, bob, null, 100)).toBeNull();
      answers(503);
      await expect(remote.sentTo(alice, bob, null, 100)).rejects.toMatchObject(
        unreachable,
      );
    });
  });

  describe('a file', () => {
    const bytes = Buffer.concat([
      Buffer.from(FILE_MAGIC_HEX, 'hex'),
      Buffer.alloc(40, 9),
    ]);

    it('is asked by its id there, and no more of it read than it was said to be', async () => {
      answers(200, bytes);

      expect(await remote.file(alice, bob, fileId, bytes.length)).toEqual(
        bytes,
      );
      expect(asked()).toMatchObject({
        as: alice,
        url: `https://there.example/e2ee/files/${fileId}`,
        accept: 'application/octet-stream',
        maxBytes: bytes.length,
      });
    });

    it('is given the time its size takes on a slow link, 2 Mbit/s', async () => {
      const size = 26_220_812;
      answers(200, bytes);

      await remote.file(alice, bob, fileId, size);

      // 110 s for the largest file; 5 s were not enough past about 1 MB.
      expect(asked().timeoutMs).toBeGreaterThanOrEqual(5_000 + size / 250);
    });

    it('is none when it is gone, of another size, or not an encrypted file', async () => {
      answers(404);
      expect(await remote.file(alice, bob, fileId, bytes.length)).toBeNull();
      answers(200, bytes);
      expect(
        await remote.file(alice, bob, fileId, bytes.length + 1),
      ).toBeNull();
      answers(200, Buffer.alloc(bytes.length, 9));
      expect(await remote.file(alice, bob, fileId, bytes.length)).toBeNull();
      answers(502);
      await expect(
        remote.file(alice, bob, fileId, bytes.length),
      ).rejects.toMatchObject(unreachable);
    });
  });
});
