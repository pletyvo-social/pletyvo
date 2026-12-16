import {
  type AccountKeys,
  type AccountRecord,
  accountRecordFromJson,
  accountRecordToJson,
  buildAccountRecord,
  deriveAccountKeys,
  equalBytes,
  formatRecoveryKey,
  fromBase64Url,
  generateRecoveryKey,
  generateRootSecret,
  openRoot,
  parseRecoveryKey,
  sealRoot,
  toBase64Url,
  verifyAccountRecord,
} from '@pletyvo/e2ee';
import type { registerUser, TestApp } from './app.js';

export type Person = Awaited<ReturnType<typeof registerUser>>;

const ACCOUNT = '/api/v1/e2ee/account';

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
}
