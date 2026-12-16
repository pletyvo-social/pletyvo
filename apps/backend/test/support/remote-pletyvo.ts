import {
  type AccountKeys,
  type AccountRecord,
  accountRecordToJson,
  buildAccountRecord,
  type ChatKeyEnvelope,
  decryptMessage,
  deriveAccountKeys,
  envelopeFromJson,
  envelopeToJson,
  fromBase64Url,
  generateRootSecret,
  type KeyHolder,
  openChatKey,
  type TextPayload,
} from '@pletyvo/e2ee';
import type { Response } from 'supertest';
import type { TestApp } from './app.js';
import { remoteHandle, signedGet } from './remote-friends.js';
import type { RemoteServer } from './remote-server.js';

/**
 * The actor of a fake remote server as a person on another Pletyvo server:
 * with keys for encrypted messages, and what such a server answers its own
 * kind at (docs/urls.md), served by the `RemoteServer`. A `RemoteServer`
 * without one is software that is not Pletyvo: those addresses are 404s.
 */
export class RemotePletyvo {
  keys: AccountKeys;
  /**
   * The person's current key record, served at `/e2ee/keys/remote`; an
   * earlier one is served for its `?version=`.
   */
  record: AccountRecord;
  private readonly records: AccountRecord[];
  /**
   * While set, what the key record's address answers in place of a
   * record: a status, as a server that is down, or one that has no
   * record for who asks.
   */
  keyRecordStatus: number | null = null;

  constructor(readonly server: RemoteServer) {
    this.keys = deriveAccountKeys(generateRootSecret());
    this.record = buildAccountRecord(this.keys, server.actorId, 1);
    this.records = [this.record];
    server.serveWith('/e2ee/keys/remote', (url) => {
      if (this.keyRecordStatus !== null) return this.keyRecordStatus;
      const version = url.searchParams.get('version');
      const record =
        version === null
          ? this.record
          : this.records.find((each) => String(each.keyVersion) === version);
      return record ? accountRecordToJson(record) : 404;
    });
  }

  /**
   * The person lost their recovery key and started over: new keys from a
   * new root, key version + 1.
   */
  reset(): void {
    this.keys = deriveAccountKeys(generateRootSecret());
    this.record = buildAccountRecord(
      this.keys,
      this.server.actorId,
      this.record.keyVersion + 1,
    );
    this.records.push(this.record);
  }

  /** Who this is, as the app knows them. */
  get person(): { id: string; handle: string; keyId: string } {
    return {
      id: this.server.actorId,
      handle: remoteHandle(this.server),
      keyId: this.server.keyId,
    };
  }

  /** The person as their own device holds them: to make and open chat keys. */
  get holder(): KeyHolder {
    return {
      actor: this.server.actorId,
      keyVersion: this.record.keyVersion,
      keys: this.keys,
    };
  }

  /** A chat key envelope, where another server asks for it. */
  serveChatKey(envelope: ChatKeyEnvelope): void {
    this.server.serve(
      `/e2ee/chat-keys/${envelope.keyId}`,
      envelopeToJson(envelope),
    );
  }

  /** What the person's outbox answers the app, whatever cursor it asks from. */
  serveOutbox(page: object): void {
    this.server.serveWith('/e2ee/outbox/remote', () => page);
  }

  /** An encrypted file of a message, by its id on this server. */
  serveFile(id: string, bytes: Uint8Array): void {
    this.server.serveBytes(`/e2ee/files/${id}`, bytes);
  }

  /** A GET of `path` on the test app, signed by this person's key. */
  get(t: TestApp, path: string): Promise<Response> {
    return signedGet(t, this.server, path);
  }

  /**
   * Opens a chat key envelope the app answered, as the person's device
   * would: verified under its creator's record, which must be given.
   */
  openKey(
    envelope: unknown,
    creatorRecord: AccountRecord,
  ): Promise<Uint8Array> {
    const parsed = envelopeFromJson(envelope);
    const other = parsed.wraps
      .map((wrap) => wrap.member)
      .find((member) => member !== this.server.actorId);
    if (!other) throw new Error('The envelope is not for two people.');
    return openChatKey(parsed, { self: this.holder, other, creatorRecord });
  }

  /** What a message says, read with a chat key this person opened. */
  read(
    chatKey: Uint8Array,
    message: {
      keyId: string;
      clientId: string;
      ciphertext: string;
      sender: string;
    },
  ): Promise<TextPayload> {
    return decryptMessage({
      chatKey,
      keyId: message.keyId,
      clientId: message.clientId,
      sender: message.sender,
      ciphertext: fromBase64Url(message.ciphertext),
    });
  }
}
