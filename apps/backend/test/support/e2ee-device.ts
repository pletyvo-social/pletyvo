import { randomUUID } from 'node:crypto';
import {
  type AccountKeys,
  type AccountRecord,
  accountRecordFromJson,
  accountRecordToJson,
  type AttachmentRef,
  buildAccountRecord,
  type ChatKeyEnvelope,
  classifyRecord,
  createChatKey,
  decryptFile,
  decryptMessage,
  deriveAccountKeys,
  E2eeError,
  encryptFile,
  encryptMessage,
  envelopeFromJson,
  envelopeToJson,
  equalBytes,
  formatRecoveryKey,
  fromBase64Url,
  generateFileKey,
  generateRecoveryKey,
  generateRootSecret,
  type KeyHolder,
  makeTrustMark,
  openChatKey,
  openRoot,
  parseRecoveryKey,
  pickSendKey,
  type RecordStanding,
  sealRoot,
  type RetentionPayload,
  type TextPayload,
  toBase64Url,
  type TrustMark,
  verifyAccountRecord,
} from '@pletyvo/e2ee';
import { retentionSchema } from '../../src/conversations/message-retention.js';
import type { registerUser, TestApp } from './app.js';

export type Person = Awaited<ReturnType<typeof registerUser>>;

const API = '/api/v1';
const ACCOUNT = `${API}/e2ee/account`;

/** A conversation as the API answers it (`Conversation`). */
export interface ConversationView {
  id: string;
  with: { id: string; username: string | null; handle: string; url: string };
  state: 'accepted' | 'request_received' | 'request_sent' | 'declined';
  blockedByMe: boolean;
  lastMessageId: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
  createdAt: string;
}

/** A file of a message as the API answers it (`MessageAttachment`). */
export interface AttachmentView {
  /** The file on this server: what to ask it for. */
  id: string;
  /** The id the encrypted message names it by. */
  ref: string;
  /** Its encrypted size. */
  size: number;
}

/** A file to send, as a person picks it. */
export interface PlainFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}

/** An uploaded file, and how the message that takes it will name it. */
export interface SealedFile {
  /** The upload's id, for `attachmentIds`. */
  id: string;
  ref: AttachmentRef;
}

/** A message row as the API answers it (`Message`). */
export interface MessageView {
  id: string;
  conversationId: string;
  senderUri: string;
  mine: boolean;
  clientId: string;
  keyId: string;
  ciphertext: string | null;
  attachments: AttachmentView[];
  createdAt: string;
  deletedAt: string | null;
  expiresAt: string | null;
  retention: string | null;
  reactions: ReactionView[];
}

/** A reaction to a message, as a page of messages carries it. */
export interface ReactionView {
  actorUri: string;
  mine: boolean;
  keyId: string;
  ciphertext: string;
  publishedAt: string;
}

/** The body of `POST /conversations/{id}/messages`. */
export interface SendBody {
  clientId: string;
  keyId: string;
  ciphertext: string;
  attachmentIds: string[];
}

/** A chat key this device verified and opened. */
interface OpenedKey {
  envelope: ChatKeyEnvelope;
  chatKey: Uint8Array;
}

/** The server says a chat key names keys someone has replaced. */
class StaleKeys extends Error {}

const marksFrom = (
  marks: { keyVersion: number; mark: string }[],
): TrustMark[] =>
  marks.map(({ keyVersion, mark }) => ({
    keyVersion,
    mark: fromBase64Url(mark),
  }));

/** What a device keeps to itself: none of it is ever sent as it is. */
interface Secrets {
  root: Uint8Array;
  keys: AccountKeys;
  keyVersion: number;
  recoveryKeyText: string;
  /** Public, and kept as signed: signing again gives other bytes. */
  record: AccountRecord;
}

/**
 * New keys for `actor` and the body of `PUT /e2ee/account` that stores
 * them: the public record, and the root sealed under a new recovery key.
 */
export async function newAccount(
  actor: string,
  keyVersion: number,
  replacesKeyVersion: number | null,
) {
  const root = generateRootSecret();
  const keys = deriveAccountKeys(root);
  const recoveryKey = generateRecoveryKey();
  const sealed = await sealRoot(root, recoveryKey, actor, keyVersion);
  const record = buildAccountRecord(keys, actor, keyVersion);
  const secrets: Secrets = {
    root,
    keys,
    keyVersion,
    recoveryKeyText: formatRecoveryKey(recoveryKey),
    record,
  };
  return {
    secrets,
    body: {
      record: accountRecordToJson(record),
      recovery: {
        salt: toBase64Url(sealed.salt),
        bundle: toBase64Url(sealed.bundle),
      },
      replacesKeyVersion,
    },
  };
}

/**
 * One of a person's devices, doing what the web app will: the reference
 * client for the encrypted messages API. It talks to the app over HTTP
 * only, and everything it knows that the server must not is in `secrets`.
 */
export class Device {
  /** Other people's records this device accepted, by actor URI: the newest of each. */
  private readonly records = new Map<string, AccountRecord>();
  private readonly conversations = new Map<string, ConversationView>();
  /** Chat keys opened so far, by key id. */
  private readonly opened = new Map<string, OpenedKey>();
  /**
   * Records accepted although they had changed: what the app warns the
   * person of before going on.
   */
  readonly warnings: { actor: string; keyVersion: number }[] = [];

  private constructor(
    private readonly t: TestApp,
    readonly person: Person,
    /** The person's actor URI, as the server names it. */
    readonly actor: string,
    private secrets: Secrets,
  ) {}

  /** Turns encrypted messages on: a new root secret and recovery key. */
  static async setUp(t: TestApp, person: Person): Promise<Device> {
    const own = await t.http().get(ACCOUNT).set(person.auth).expect(200);
    const actor = own.body.actor as string;
    const { secrets, body } = await newAccount(actor, 1, null);
    await t.http().put(ACCOUNT).set(person.auth).send(body).expect(200);
    return new Device(t, person, actor, secrets);
  }

  /** Another device of the person: the root comes back with the recovery key. */
  static async recover(
    t: TestApp,
    person: Person,
    recoveryKeyText: string,
  ): Promise<Device> {
    const { body } = await t.http().get(ACCOUNT).set(person.auth).expect(200);
    const record = accountRecordFromJson(body.record);
    const root = await openRoot(
      {
        salt: fromBase64Url(body.recovery.salt as string),
        bundle: fromBase64Url(body.recovery.bundle as string),
      },
      parseRecoveryKey(recoveryKeyText),
      body.actor as string,
      record.keyVersion,
    );
    const keys = deriveAccountKeys(root);
    // The record the server shows must be of the root that just opened.
    if (
      record.actor !== body.actor ||
      !verifyAccountRecord(record) ||
      !equalBytes(record.signingKey, keys.signing.publicKey) ||
      !equalBytes(record.encryptionKey, keys.encryption.publicKey)
    )
      throw new Error('The server answered a record of other keys.');
    return new Device(t, person, record.actor, {
      root,
      keys,
      keyVersion: record.keyVersion,
      recoveryKeyText,
      record,
    });
  }

  get recoveryKeyText(): string {
    return this.secrets.recoveryKeyText;
  }

  get keyVersion(): number {
    return this.secrets.keyVersion;
  }

  get keys(): AccountKeys {
    return this.secrets.keys;
  }

  /** For tests that look for it where it must not be. */
  get rootSecret(): Uint8Array {
    return this.secrets.root;
  }

  /** The person's public record, as this device signed or checked it. */
  get record(): AccountRecord {
    return this.secrets.record;
  }

  /**
   * The recovery key is lost: new keys from a new root, key version + 1.
   * What was encrypted to the old keys stays shut to this person.
   */
  async reset(): Promise<void> {
    const { secrets, body } = await newAccount(
      this.actor,
      this.keyVersion + 1,
      this.keyVersion,
    );
    await this.t
      .http()
      .put(ACCOUNT)
      .set(this.person.auth)
      .send(body)
      .expect(200);
    this.secrets = secrets;
    // A new root: nothing the old one opened or marked is this device's.
    this.records.clear();
    this.opened.clear();
  }

  /** The same keys under a new recovery key; the old one opens nothing. */
  async changeRecoveryKey(): Promise<void> {
    const recoveryKey = generateRecoveryKey();
    const sealed = await sealRoot(
      this.secrets.root,
      recoveryKey,
      this.actor,
      this.keyVersion,
    );
    await this.t
      .http()
      .put(`${ACCOUNT}/recovery`)
      .set(this.person.auth)
      .send({
        keyVersion: this.keyVersion,
        salt: toBase64Url(sealed.salt),
        bundle: toBase64Url(sealed.bundle),
      })
      .expect(204);
    this.secrets = {
      ...this.secrets,
      recoveryKeyText: formatRecoveryKey(recoveryKey),
    };
  }

  private get holder(): KeyHolder {
    return { actor: this.actor, keyVersion: this.keyVersion, keys: this.keys };
  }

  private get(path: string) {
    return this.t.http().get(`${API}${path}`).set(this.person.auth);
  }

  private post(path: string, body: object) {
    return this.t.http().post(`${API}${path}`).set(this.person.auth).send(body);
  }

  /**
   * Someone's current key record, with its own signature verified, and
   * where it stands with this person's devices. A first contact is
   * accepted and marked, so every device of theirs knows it from then on.
   * A changed one is for the person to accept (`trust()`).
   */
  async recordOf(
    handle: string,
  ): Promise<{ record: AccountRecord; standing: RecordStanding }> {
    const { body } = await this.get(`/e2ee/keys/${handle}`).expect(200);
    const record = accountRecordFromJson(body.record);
    if (!verifyAccountRecord(record))
      throw new Error('The server answered a record that does not verify.');
    const standing = classifyRecord(
      this.keys.trustKey,
      record,
      marksFrom(body.marks),
    );
    if (standing === 'first_contact') await this.trust(handle, record);
    if (standing === 'trusted') this.records.set(record.actor, record);
    return { record, standing };
  }

  /** Accepts `record` as that person's: this device's mark, kept by the server. */
  async trust(handle: string, record: AccountRecord): Promise<void> {
    await this.t
      .http()
      .put(`${API}/e2ee/trust/${handle}`)
      .set(this.person.auth)
      .send({
        keyVersion: record.keyVersion,
        mark: toBase64Url(makeTrustMark(this.keys.trustKey, record)),
      })
      .expect(204);
    this.records.set(record.actor, record);
  }

  /** The conversation with someone, made if there is none. */
  async open(handle: string): Promise<ConversationView> {
    const { body } = await this.post('/conversations', { handle }).expect(200);
    const conversation = body as ConversationView;
    this.conversations.set(conversation.id, conversation);
    return conversation;
  }

  /**
   * The request body of a send: `text` sealed under the conversation's
   * send key, which is made and posted first when none fits (`newKey`:
   * even when one does). `files` are uploads the message takes: their
   * names and keys go inside the ciphertext, their ids beside it.
   */
  async seal(
    conversationId: string,
    text: string,
    {
      clientId = randomUUID(),
      newKey = false,
      files = [],
    }: { clientId?: string; newKey?: boolean; files?: SealedFile[] } = {},
  ): Promise<SendBody> {
    const conversation = await this.conversation(conversationId);
    const { envelope, chatKey } = await this.sendKey(conversation, newKey);
    const payload: TextPayload = {
      v: 1,
      type: 'text',
      text,
      sentAt: new Date().toISOString(),
      attachments: files.map((file) => file.ref),
    };
    const ciphertext = await encryptMessage({
      chatKey,
      keyId: envelope.keyId,
      clientId,
      sender: this.actor,
      payload,
    });
    return {
      clientId,
      keyId: envelope.keyId,
      ciphertext: toBase64Url(ciphertext),
      attachmentIds: files.map((file) => file.id),
    };
  }

  /**
   * Encrypts a file under a key of its own and uploads the ciphertext for
   * this conversation. The server gets neither the key nor the name: the
   * message that takes the file carries them, encrypted.
   */
  async upload(conversationId: string, file: PlainFile): Promise<SealedFile> {
    const key = generateFileKey();
    const encrypted = await encryptFile(key, file.bytes);
    const { body } = await this.t
      .http()
      .post(`${API}/conversations/${conversationId}/attachments`)
      .set(this.person.auth)
      .attach('file', Buffer.from(encrypted), 'file')
      .expect(201);
    const stored = body as AttachmentView;
    return {
      id: stored.id,
      ref: {
        id: stored.ref,
        key: toBase64Url(key),
        name: file.name,
        type: file.type,
        size: file.bytes.length,
      },
    };
  }

  /** Sends `text` with one file. */
  async sendFile(
    conversationId: string,
    text: string,
    file: PlainFile,
  ): Promise<MessageView> {
    return this.send(conversationId, text, {
      files: [await this.upload(conversationId, file)],
    });
  }

  /**
   * A file of a message this device decrypted: asks for its link, fetches
   * the ciphertext from where the link points, and decrypts it with the
   * key the message carries.
   */
  async download(
    conversationId: string,
    view: MessageView,
    ref: AttachmentRef,
  ): Promise<Uint8Array> {
    const file = view.attachments.find((each) => each.ref === ref.id);
    if (!file) throw new Error('The message has no such file.');
    const { body } = await this.get(
      `/conversations/${conversationId}/attachments/${file.id}`,
    ).expect(200);
    const link = new URL((body as { url: string }).url);
    const res = await this.t
      .http()
      .get(link.pathname)
      .buffer(true)
      .parse((stream, done) => {
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    return decryptFile(fromBase64Url(ref.key), res.body as Buffer);
  }

  /**
   * Sends `text`. When the server says the keys in use were replaced (the
   * other person started over), reads their record again, accepts it,
   * noting that in `warnings`, and sends once more under a new chat key.
   */
  async send(
    conversationId: string,
    text: string,
    options: { clientId?: string; newKey?: boolean; files?: SealedFile[] } = {},
  ): Promise<MessageView> {
    const clientId = options.clientId ?? randomUUID();
    const attempt = async (): Promise<MessageView> => {
      const body = await this.seal(conversationId, text, {
        ...options,
        clientId,
      });
      const res = await this.post(
        `/conversations/${conversationId}/messages`,
        body,
      );
      if (res.status === 409 && res.body.errorCode === 'E2EE_KEY_VERSION_STALE')
        throw new StaleKeys();
      if (res.status !== 201 && res.status !== 200)
        throw new Error(`Send answered ${res.status} ${res.body.errorCode}`);
      return res.body as MessageView;
    };
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof StaleKeys)) throw error;
      const conversation = await this.conversation(conversationId);
      const { record, standing } = await this.recordOf(
        conversation.with.handle,
      );
      if (standing === 'changed') {
        this.warnings.push({
          actor: record.actor,
          keyVersion: record.keyVersion,
        });
        await this.trust(conversation.with.handle, record);
      }
      return attempt();
    }
  }

  /**
   * A page of the conversation, each row with what it says. `payload` is
   * null for a deleted message, for one whose chat key this device can't
   * verify or open, and for a change of retention: that is `retention`,
   * kept only when the server applied the value the sender sealed (as the
   * app's `Device.read()` does).
   */
  async read(
    conversationId: string,
    query: { before?: string; after?: string; limit?: number } = {},
  ): Promise<
    {
      view: MessageView;
      payload: TextPayload | null;
      retention: RetentionPayload | null;
    }[]
  > {
    const conversation = await this.conversation(conversationId);
    // The page first: opening a chat with someone on another server may
    // bring messages, and with them chat keys, that were not here before.
    const { body } = await this.get(`/conversations/${conversationId}/messages`)
      .query(query)
      .expect(200);
    const keys = await this.chatKeys(conversation);
    const rows: {
      view: MessageView;
      payload: TextPayload | null;
      retention: RetentionPayload | null;
    }[] = [];
    const minutes = (value: string | null) => {
      const parsed = retentionSchema.safeParse(value);
      return parsed.success ? parsed.data : null;
    };
    for (const view of body.items as MessageView[]) {
      const key = keys.get(view.keyId);
      let payload: TextPayload | null = null;
      let retention: RetentionPayload | null = null;
      if (view.ciphertext !== null && key) {
        try {
          const said = await decryptMessage({
            chatKey: key.chatKey,
            keyId: view.keyId,
            clientId: view.clientId,
            sender: view.senderUri,
            ciphertext: fromBase64Url(view.ciphertext),
          });
          if (said.type === 'text' && view.retention === null) payload = said;
          if (
            said.type === 'retention' &&
            minutes(view.retention) !== null &&
            minutes(view.retention) === minutes(said.value)
          )
            retention = said;
        } catch (error) {
          if (!(error instanceof E2eeError)) throw error;
        }
      }
      rows.push({ view, payload, retention });
    }
    return rows;
  }

  /** For tests that look for chat keys where they must not be. */
  async chatKeysOf(
    conversationId: string,
  ): Promise<{ keyId: string; chatKey: Uint8Array }[]> {
    const keys = await this.chatKeys(await this.conversation(conversationId));
    return [...keys].map(([keyId, { chatKey }]) => ({ keyId, chatKey }));
  }

  private async conversation(id: string): Promise<ConversationView> {
    const known = this.conversations.get(id);
    if (known) return known;
    // A device that didn't open it, as from a link or a notification.
    const { body } = await this.get(`/conversations/${id}`).expect(200);
    this.conversations.set(id, body as ConversationView);
    return body as ConversationView;
  }

  /** The other person's record this device goes by, read when it has none. */
  private async otherRecord(
    conversation: ConversationView,
  ): Promise<AccountRecord> {
    const other = conversation.with;
    const record =
      this.records.get(other.url) ?? (await this.recordOf(other.handle)).record;
    if (record.actor !== other.url)
      throw new Error('The server answered a record of someone else.');
    if (!this.records.has(other.url))
      throw new Error('Their keys changed: accept the new record first.');
    return record;
  }

  /**
   * Whether this device goes by `record` as its person's. Its own: the
   * keys it holds. The other person's: one a device of this person
   * accepted (a trust mark), or the first ever seen of them, which is
   * accepted and marked now. A changed one is not, until the person
   * accepts it.
   */
  private async accepts(
    conversation: ConversationView,
    record: AccountRecord,
    marks: TrustMark[],
  ): Promise<boolean> {
    if (record.actor === this.actor)
      return (
        record.keyVersion === this.keyVersion &&
        equalBytes(record.signingKey, this.keys.signing.publicKey)
      );
    if (record.actor !== conversation.with.url || !verifyAccountRecord(record))
      return false;
    const standing = classifyRecord(this.keys.trustKey, record, marks);
    if (standing === 'first_contact') {
      await this.trust(conversation.with.handle, record);
      marks.push({
        keyVersion: record.keyVersion,
        mark: makeTrustMark(this.keys.trustKey, record),
      });
      return true;
    }
    return standing === 'trusted';
  }

  /** The conversation's chat keys this device verified and opened, by key id. */
  private async chatKeys(
    conversation: ConversationView,
  ): Promise<Map<string, OpenedKey>> {
    const { body } = await this.get(
      `/conversations/${conversation.id}/keys`,
    ).expect(200);
    const marks = marksFrom(body.marks);
    const keys = new Map<string, OpenedKey>();
    for (const item of body.items as {
      envelope: { keyId: string };
      creatorRecord: unknown;
    }[]) {
      const known = this.opened.get(item.envelope.keyId);
      if (known) {
        keys.set(item.envelope.keyId, known);
        continue;
      }
      if (item.creatorRecord === null) continue;
      try {
        const envelope = envelopeFromJson(item.envelope);
        const creatorRecord = accountRecordFromJson(item.creatorRecord);
        if (
          creatorRecord.actor !== envelope.creator ||
          creatorRecord.keyVersion !== envelope.creatorKeyVersion ||
          !(await this.accepts(conversation, creatorRecord, marks))
        )
          continue;
        const chatKey = await openChatKey(envelope, {
          self: this.holder,
          other: conversation.with.url,
          creatorRecord,
        });
        const key = { envelope, chatKey };
        this.opened.set(envelope.keyId, key);
        keys.set(envelope.keyId, key);
      } catch (error) {
        // Not for these keys, or not what it says it is: unusable, not fatal.
        if (!(error instanceof E2eeError)) throw error;
      }
    }
    return keys;
  }

  /** The key to send with: the one both people's devices pick, or a new one. */
  private async sendKey(
    conversation: ConversationView,
    fresh: boolean,
  ): Promise<OpenedKey> {
    const other = await this.otherRecord(conversation);
    const keys = await this.chatKeys(conversation);
    if (!fresh) {
      const picked = pickSendKey(
        [...keys.values()].map((key) => key.envelope),
        { [this.actor]: this.keyVersion, [other.actor]: other.keyVersion },
      );
      if (picked) return keys.get(picked.keyId)!;
    }
    const made = await createChatKey({
      creator: this.holder,
      members: [this.record, other],
    });
    const res = await this.post(`/conversations/${conversation.id}/keys`, {
      envelope: envelopeToJson(made.envelope),
    });
    if (res.status === 409 && res.body.errorCode === 'E2EE_KEY_VERSION_STALE')
      throw new StaleKeys();
    if (res.status !== 201)
      throw new Error(
        `Adding a key answered ${res.status} ${res.body.errorCode}`,
      );
    this.opened.set(made.envelope.keyId, made);
    return made;
  }
}
