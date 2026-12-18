import { randomUUID } from 'node:crypto';
import {
  type AccountKeys,
  type AccountRecord,
  accountRecordToJson,
  type AttachmentRef,
  buildAccountRecord,
  type ChatKeyEnvelope,
  createChatKey,
  decryptMessage,
  deriveAccountKeys,
  encryptFile,
  encryptMessage,
  envelopeFromJson,
  envelopeToJson,
  fromBase64Url,
  generateFileKey,
  generateRootSecret,
  type KeyHolder,
  openChatKey,
  type TextPayload,
  toBase64Url,
} from '@pletyvo/e2ee';
import type { Response } from 'supertest';
import type { TestApp } from './app.js';
import { remoteHandle, signedGet } from './remote-friends.js';
import type { RemoteServer } from './remote-server.js';

/** The media type of an encrypted message between two Pletyvo servers. */
export const MESSAGE_MEDIA_TYPE = 'application/vnd.pletyvo.e2ee-message+json';

/** A chat key as the device that made it has it. */
export interface MadeKey {
  envelope: ChatKeyEnvelope;
  chatKey: Uint8Array;
}

/** A message the person wrote, as their own server keeps it. */
export interface SealedMessage {
  /** Its permanent id, on the person's server. */
  uri: string;
  clientId: string;
  keyId: string;
  /** Base64url. */
  ciphertext: string;
  /** Its files, by their ids on the person's server, with their encrypted sizes. */
  attachments: { id: string; size: number }[];
  /** The chat key it is under. */
  key: MadeKey;
  /** The person deleted it since: the outbox lists it empty. */
  deleted?: boolean;
}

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
  /** What the person's outbox holds for who asks; none until `serveOutbox()`. */
  private outbox: { messages: SealedMessage[]; accepted: boolean } | null =
    null;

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
    server.serveWith('/e2ee/outbox/remote', (url) => {
      if (!this.outbox) return 404;
      const { messages, accepted } = this.outbox;
      const after = url.searchParams.get('after');
      const limit = Number(url.searchParams.get('limit') ?? 100);
      const from =
        after === null
          ? 0
          : messages.findIndex((each) => cursorOf(each) === after) + 1;
      const page = messages.slice(from, from + limit);
      return {
        v: 1,
        accepted,
        items: page.map((each) => ({
          cursor: cursorOf(each),
          uri: each.uri,
          clientId: each.clientId,
          keyId: each.keyId,
          ciphertext: each.deleted ? null : each.ciphertext,
          attachments: each.attachments,
          deleted: each.deleted === true,
        })),
        next: from + limit < messages.length ? cursorOf(page.at(-1)!) : null,
      };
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

  /**
   * What the person's outbox holds for who asks from here on: these
   * messages, oldest first, in pages after a cursor as a Pletyvo server
   * answers them, and whether the conversation is `accepted` there.
   * Without this the outbox is a 404: no conversation with who asks.
   */
  serveOutbox(messages: SealedMessage[], accepted = true): void {
    this.outbox = { messages, accepted };
  }

  /**
   * A message of this person's for the person `to` is the record of,
   * encrypted as their device does it: under `key`, or under a chat key
   * made for the two now. The key's envelope is served where another
   * server asks for it, unless `served` is false. Each of `files` is
   * encrypted under a key of its own, which only the message carries, and
   * served by an id of this server.
   */
  async sealedTo(
    to: AccountRecord,
    text: string,
    {
      key,
      files = [],
      served = true,
    }: {
      key?: MadeKey;
      files?: { name: string; type: string; bytes: Uint8Array }[];
      served?: boolean;
    } = {},
  ): Promise<SealedMessage> {
    const made =
      key ??
      (await createChatKey({
        creator: this.holder,
        members: [this.record, to],
      }));
    if (served) this.serveChatKey(made.envelope);
    const refs: AttachmentRef[] = [];
    const attachments: { id: string; size: number }[] = [];
    for (const file of files) {
      const fileKey = generateFileKey();
      const encrypted = await encryptFile(fileKey, file.bytes);
      const id = randomUUID();
      this.serveFile(id, encrypted);
      refs.push({
        id,
        key: toBase64Url(fileKey),
        name: file.name,
        type: file.type,
        size: file.bytes.length,
      });
      attachments.push({ id, size: encrypted.length });
    }
    const clientId = randomUUID();
    const ciphertext = await encryptMessage({
      chatKey: made.chatKey,
      keyId: made.envelope.keyId,
      clientId,
      sender: this.server.actorId,
      payload: {
        v: 1,
        type: 'text',
        text,
        sentAt: new Date().toISOString(),
        attachments: refs,
      },
    });
    return {
      uri: `${this.server.origin}/e2ee/messages/${randomUUID()}`,
      clientId,
      keyId: made.envelope.keyId,
      ciphertext: toBase64Url(ciphertext),
      attachments,
      key: made,
    };
  }

  /**
   * The activity that takes the message to the server of `to` (an actor's
   * id): a `Create` of a `ChatMessage` for them alone, as a Pletyvo server
   * sends it, with `changes` over the `ChatMessage`.
   */
  message(
    sealed: SealedMessage,
    to: string,
    changes: Record<string, unknown> = {},
  ) {
    return {
      '@context': [
        'https://www.w3.org/ns/activitystreams',
        { ChatMessage: 'http://litepub.social/ns#ChatMessage' },
      ],
      id: `${sealed.uri}#create`,
      type: 'Create',
      actor: this.server.actorId,
      to,
      object: {
        id: sealed.uri,
        type: 'ChatMessage',
        attributedTo: this.server.actorId,
        to,
        mediaType: MESSAGE_MEDIA_TYPE,
        content: JSON.stringify({
          v: 1,
          clientId: sealed.clientId,
          keyId: sealed.keyId,
          ciphertext: sealed.ciphertext,
          attachments: sealed.attachments,
        }),
        published: new Date().toISOString(),
        ...changes,
      },
    };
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

  /** What a text message says, read with a chat key this person opened. */
  async read(
    chatKey: Uint8Array,
    message: {
      keyId: string;
      clientId: string;
      ciphertext: string;
      sender: string;
    },
  ): Promise<TextPayload> {
    const said = await decryptMessage({
      chatKey,
      keyId: message.keyId,
      clientId: message.clientId,
      sender: message.sender,
      ciphertext: fromBase64Url(message.ciphertext),
    });
    if (said.type !== 'text')
      throw new Error(`Not a text message: ${said.type}`);
    return said;
  }
}

/** Where a message is in its sender's outbox: its id there. */
function cursorOf(message: SealedMessage): string {
  return message.uri.slice(message.uri.lastIndexOf('/') + 1);
}
