import {
  accountRecordFromJson,
  formatRecoveryKey,
  generateRecoveryKey,
  makeTrustMark,
  toBase64Url,
  verifyAccountRecord,
} from '@pletyvo/e2ee';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ActorsService } from '../src/actors/actors.service.js';
import type { Env } from '../src/config/env.schema.js';
import { E2eeAccounts } from '../src/e2ee/e2ee-accounts.service.js';
import { accountRecordSchema } from '../src/e2ee/e2ee.schemas.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { Device, newAccount, type Person } from './support/e2ee-device.js';

const ACCOUNT = '/api/v1/e2ee/account';

describe('E2EE account (e2e)', () => {
  let t: TestApp;
  let db: DataSource;

  beforeAll(async () => {
    t = await createTestApp();
    db = t.app.get(DataSource);
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();
  const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
  const instanceUrl = () =>
    t.app
      .get<ConfigService<Env, true>>(ConfigService)
      .get('INSTANCE_URL', { infer: true });

  const actorIdOf = async (person: Person): Promise<string> => {
    const [row] = await db.query<{ id: string }[]>(
      `SELECT id FROM actors WHERE username = $1 AND domain IS NULL`,
      [person.account.username],
    );
    return row.id;
  };

  it('before setup: the user`s own actor address, and no record', async () => {
    const me = await registerUser(t);
    const res = await http().get(ACCOUNT).set(me.auth).expect(200);
    expect(res.body).toEqual({
      actor: `${instanceUrl()}/users/${me.account.username}`,
      record: null,
      recovery: null,
    });
  });

  it('keeps a record that verifies, and the sealed root', async () => {
    const me = await registerUser(t);
    const device = await Device.setUp(t, me);

    const res = await http().get(ACCOUNT).set(me.auth).expect(200);
    expect(res.body.actor).toBe(device.actor);
    const record = accountRecordFromJson(res.body.record);
    expect(verifyAccountRecord(record)).toBe(true);
    expect(record).toEqual(device.record);
    expect(record.keyVersion).toBe(1);
    // 16 and 60 bytes as base64url.
    expect(res.body.recovery.salt).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(res.body.recovery.bundle).toMatch(/^[A-Za-z0-9_-]{80}$/);
    expect(Object.keys(res.body).sort()).toEqual([
      'actor',
      'record',
      'recovery',
    ]);
  });

  it('answers the stored account when it is set up', async () => {
    const me = await registerUser(t);
    const { body } = await newAccount(
      `${instanceUrl()}/users/${me.account.username}`,
      1,
      null,
    );
    const res = await http().put(ACCOUNT).set(me.auth).send(body).expect(200);
    expect(res.body).toEqual({
      actor: body.record.actor,
      record: body.record,
      recovery: body.recovery,
    });
  });

  it('gives a new device the same keys for the recovery key, and nothing for another', async () => {
    const me = await registerUser(t);
    const first = await Device.setUp(t, me);

    const second = await Device.recover(t, me, first.recoveryKeyText);
    expect(second.keys.signing.publicKey).toEqual(first.keys.signing.publicKey);
    expect(second.keys.encryption.secretKey).toEqual(
      first.keys.encryption.secretKey,
    );
    expect(second.keyVersion).toBe(1);
    // As people type it: lower case, no dashes.
    const typed = first.recoveryKeyText.toLowerCase().replaceAll('-', ' ');
    expect((await Device.recover(t, me, typed)).keys.trustKey).toEqual(
      first.keys.trustKey,
    );

    await expect(
      Device.recover(t, me, formatRecoveryKey(generateRecoveryKey())),
    ).rejects.toMatchObject({ code: 'recovery_key_wrong' });
  });

  it('refuses a second first setup', async () => {
    const me = await registerUser(t);
    const device = await Device.setUp(t, me);

    for (const keyVersion of [1, 2]) {
      const { body } = await newAccount(device.actor, keyVersion, null);
      const res = await http().put(ACCOUNT).set(me.auth).send(body).expect(409);
      expect(res.body.errorCode).toBe('E2EE_KEY_VERSION_CONFLICT');
    }
    const res = await http().get(ACCOUNT).set(me.auth).expect(200);
    expect(accountRecordFromJson(res.body.record)).toEqual(device.record);
  });

  it('refuses a first setup that does not start at key version 1', async () => {
    const me = await registerUser(t);
    const actor = `${instanceUrl()}/users/${me.account.username}`;
    for (const [keyVersion, replaces] of [
      [2, null],
      [2, 1],
      [1, 1],
    ] as const) {
      const { body } = await newAccount(actor, keyVersion, replaces);
      const res = await http().put(ACCOUNT).set(me.auth).send(body).expect(409);
      expect(res.body.errorCode).toBe('E2EE_KEY_VERSION_CONFLICT');
    }
    const res = await http().get(ACCOUNT).set(me.auth).expect(200);
    expect(res.body.record).toBeNull();
  });

  it('a reset makes key version 2, once', async () => {
    const me = await registerUser(t);
    const device = await Device.setUp(t, me);
    const stale = await Device.recover(t, me, device.recoveryKeyText);
    const oldSigningKey = device.keys.signing.publicKey;

    await device.reset();
    expect(device.keyVersion).toBe(2);
    expect(device.keys.signing.publicKey).not.toEqual(oldSigningKey);

    const res = await http().get(ACCOUNT).set(me.auth).expect(200);
    const record = accountRecordFromJson(res.body.record);
    expect(record).toEqual(device.record);
    expect(record.keyVersion).toBe(2);
    expect(verifyAccountRecord(record)).toBe(true);
    // The new root, under the new recovery key.
    const again = await Device.recover(t, me, device.recoveryKeyText);
    expect(again.keys.trustKey).toEqual(device.keys.trustKey);

    // A device that still thinks version 1 is current.
    const { body } = await newAccount(stale.actor, 2, 1);
    const refused = await http()
      .put(ACCOUNT)
      .set(me.auth)
      .send(body)
      .expect(409);
    expect(refused.body.errorCode).toBe('E2EE_KEY_VERSION_CONFLICT');
    // And one that skips a version.
    const skipped = await newAccount(device.actor, 4, 2);
    await http().put(ACCOUNT).set(me.auth).send(skipped.body).expect(409);

    // The old version stays, for what was signed with it, without its sealed root.
    const rows = await db.query<
      {
        key_version: number;
        current: boolean;
        recovery_salt: Buffer | null;
        recovery_bundle: Buffer | null;
        signing_key: Buffer;
      }[]
    >(
      `SELECT key_version, current, recovery_salt, recovery_bundle, signing_key
         FROM e2ee_accounts WHERE actor_id = $1 ORDER BY key_version`,
      [await actorIdOf(me)],
    );
    expect(rows.map((row) => [row.key_version, row.current])).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(rows[0].recovery_salt).toBeNull();
    expect(rows[0].recovery_bundle).toBeNull();
    expect(hex(rows[0].signing_key)).toBe(hex(oldSigningKey));
    expect(rows[1].recovery_bundle).toHaveLength(60);
  });

  it('refuses a record that names someone else', async () => {
    const me = await registerUser(t);
    const other = await registerUser(t);
    for (const actor of [
      `${instanceUrl()}/users/${other.account.username}`,
      `https://elsewhere.example/users/${me.account.username}`,
    ]) {
      const { body } = await newAccount(actor, 1, null);
      const res = await http().put(ACCOUNT).set(me.auth).send(body).expect(422);
      expect(res.body.errorCode).toBe('E2EE_RECORD_MISMATCH');
    }
    const res = await http().get(ACCOUNT).set(other.auth).expect(200);
    expect(res.body.record).toBeNull();
  });

  it('refuses keys, signatures and bundles of the wrong size or form', async () => {
    const me = await registerUser(t);
    const actor = `${instanceUrl()}/users/${me.account.username}`;
    const { body } = await newAccount(actor, 1, null);
    const { record, recovery } = body;
    const short = (text: string) => text.slice(0, -2);

    const cases: [string, object][] = [
      // One byte short.
      [
        'record.signingKey',
        {
          ...body,
          record: { ...record, signingKey: short(record.signingKey) },
        },
      ],
      [
        'record.encryptionKey',
        {
          ...body,
          record: { ...record, encryptionKey: `${record.encryptionKey}AA` },
        },
      ],
      [
        'record.signature',
        {
          ...body,
          record: { ...record, signature: record.signature.replace(/.$/, '+') },
        },
      ],
      ['record.v', { ...body, record: { ...record, v: 2 } }],
      ['record.keyVersion', { ...body, record: { ...record, keyVersion: 0 } }],
      ['record.actor', { ...body, record: { ...record, actor: 'alice' } }],
      ['record.extra', { ...body, record: { ...record, extra: 1 } }],
      [
        'recovery.salt',
        { ...body, recovery: { ...recovery, salt: short(recovery.salt) } },
      ],
      [
        'recovery.bundle',
        {
          ...body,
          recovery: { ...recovery, bundle: `${recovery.bundle}AAAA` },
        },
      ],
      ['replacesKeyVersion', { ...body, replacesKeyVersion: 'none' }],
      ['replacesKeyVersion', { record, recovery }],
    ];
    for (const [path, wrong] of cases) {
      const res = await http().put(ACCOUNT).set(me.auth).send(wrong);
      expect(res.status, path).toBe(400);
      expect(res.body.errorCode).toBe('VALIDATION_FAILED');
      expect(
        (res.body.issues as { path: string }[]).map((issue) => issue.path),
        path,
      ).toEqual([path]);
    }
    // Nothing of a refused request is echoed back.
    const res = await http()
      .put(ACCOUNT)
      .set(me.auth)
      .send(cases[0][1])
      .expect(400);
    expect(JSON.stringify(res.body)).not.toContain(
      record.signingKey.slice(0, 40),
    );
    // And nothing was stored.
    const own = await http().get(ACCOUNT).set(me.auth).expect(200);
    expect(own.body.record).toBeNull();
  });

  it('refuses base64url that says the same bytes another way', () => {
    // 16 bytes are 22 characters, the last with four spare bits: `Q` (010000)
    // and `R` (010001) decode alike, and only the first is what devices write.
    const text = (last: string) => `${'A'.repeat(21)}${last}`;
    const key = { v: 1, actor: 'https://a.example/users/a', keyVersion: 1 };
    const full = {
      ...key,
      signingKey: toBase64Url(new Uint8Array(1984)),
      encryptionKey: toBase64Url(new Uint8Array(1216)),
      signature: toBase64Url(new Uint8Array(3373)),
    };
    expect(accountRecordSchema.safeParse(full).success).toBe(true);
    expect(
      accountRecordSchema.safeParse({
        ...full,
        // 1984 bytes: 2646 characters, the last with four spare bits too.
        signingKey: full.signingKey.replace(/.$/, 'B'),
      }).success,
    ).toBe(false);
    expect(Buffer.from(text('Q'), 'base64url')).toEqual(
      Buffer.from(text('R'), 'base64url'),
    );
  });

  it('changes the recovery key: the new one opens the root, the old one does not', async () => {
    const me = await registerUser(t);
    const device = await Device.setUp(t, me);
    const old = device.recoveryKeyText;

    await device.changeRecoveryKey();
    expect(device.recoveryKeyText).not.toBe(old);

    const recovered = await Device.recover(t, me, device.recoveryKeyText);
    expect(recovered.keys.signing.publicKey).toEqual(
      device.keys.signing.publicKey,
    );
    await expect(Device.recover(t, me, old)).rejects.toMatchObject({
      code: 'recovery_key_wrong',
    });
    // The record did not change.
    const res = await http().get(ACCOUNT).set(me.auth).expect(200);
    expect(accountRecordFromJson(res.body.record)).toEqual(device.record);
  });

  it('refuses a recovery bundle for a key version that is not the current one', async () => {
    const me = await registerUser(t);
    const none = await registerUser(t);
    const device = await Device.setUp(t, me);
    await device.reset();
    const sealed = {
      salt: toBase64Url(new Uint8Array(16)),
      bundle: toBase64Url(new Uint8Array(60)),
    };

    for (const keyVersion of [1, 3]) {
      const res = await http()
        .put(`${ACCOUNT}/recovery`)
        .set(me.auth)
        .send({ keyVersion, ...sealed })
        .expect(409);
      expect(res.body.errorCode).toBe('E2EE_KEY_VERSION_CONFLICT');
    }
    const res = await http()
      .put(`${ACCOUNT}/recovery`)
      .set(none.auth)
      .send({ keyVersion: 1, ...sealed })
      .expect(404);
    expect(res.body.errorCode).toBe('E2EE_NOT_SET_UP');
    await http()
      .put(`${ACCOUNT}/recovery`)
      .set(me.auth)
      .send({ keyVersion: 2, salt: sealed.salt })
      .expect(400);
    // The bundle that was there still opens.
    await Device.recover(t, me, device.recoveryKeyText);
  });

  it('holds nothing of the root secret, the recovery key or a private key', async () => {
    const me = await registerUser(t);
    const device = await Device.setUp(t, me);
    await device.changeRecoveryKey();

    const rows = await db.query<Record<string, unknown>[]>(
      `SELECT * FROM e2ee_accounts WHERE actor_id = $1`,
      [await actorIdOf(me)],
    );
    expect(rows).toHaveLength(1);
    const stored = Object.values(rows[0])
      .map((value) => (Buffer.isBuffer(value) ? hex(value) : String(value)))
      .join('|');
    expect(stored).toContain(hex(device.keys.signing.publicKey));
    for (const secret of [
      device.rootSecret,
      device.keys.signing.ed25519Secret,
      device.keys.encryption.secretKey.slice(0, 32),
      device.keys.trustKey,
    ])
      expect(stored).not.toContain(hex(secret.slice(0, 16)));
    expect(stored).not.toContain(device.recoveryKeyText);
  });

  it('needs a sign-in', async () => {
    await http().get(ACCOUNT).expect(401);
    await http().put(ACCOUNT).send({}).expect(401);
    await http().put(`${ACCOUNT}/recovery`).send({}).expect(401);
  });

  describe('trust marks and other servers` records (the service)', () => {
    const accounts = () => t.app.get(E2eeAccounts);

    it('keeps one mark per person and key version, replaced when put again', async () => {
      const [me, friend, other] = await Promise.all([
        registerUser(t),
        registerUser(t),
        registerUser(t),
      ]);
      const mine = await Device.setUp(t, me);
      const theirs = await Device.setUp(t, friend);
      const [meId, friendId, otherId] = await Promise.all(
        [me, friend, other].map(actorIdOf),
      );
      const mark = Buffer.from(
        makeTrustMark(mine.keys.trustKey, theirs.record),
      );

      expect(await accounts().marksAbout(meId, friendId)).toEqual([]);
      await accounts().putMark(meId, friendId, 1, Buffer.alloc(32, 7));
      await accounts().putMark(meId, friendId, 1, mark);
      await accounts().putMark(meId, friendId, 2, Buffer.alloc(32, 9));
      await accounts().putMark(otherId, friendId, 1, Buffer.alloc(32, 1));

      expect(await accounts().marksAbout(meId, friendId)).toEqual([
        { keyVersion: 1, mark: mark.toString('base64url') },
        { keyVersion: 2, mark: Buffer.alloc(32, 9).toString('base64url') },
      ]);
      // Mine about them, not theirs about me.
      expect(await accounts().marksAbout(friendId, meId)).toEqual([]);
    });

    it('a reset deletes the person`s own marks, not those about them', async () => {
      const [me, friend] = await Promise.all([
        registerUser(t),
        registerUser(t),
      ]);
      const mine = await Device.setUp(t, me);
      await Device.setUp(t, friend);
      const [meId, friendId] = await Promise.all([me, friend].map(actorIdOf));
      await accounts().putMark(meId, friendId, 1, Buffer.alloc(32, 1));
      await accounts().putMark(friendId, meId, 1, Buffer.alloc(32, 2));

      await mine.reset();

      // Made under the old trust key: the new one cannot check them.
      expect(await accounts().marksAbout(meId, friendId)).toEqual([]);
      expect(await accounts().marksAbout(friendId, meId)).toHaveLength(1);
    });

    it('finds a person`s current record and each version of it', async () => {
      const me = await registerUser(t);
      const meId = await actorIdOf(me);
      expect(await accounts().current(meId)).toBeNull();
      const device = await Device.setUp(t, me);
      const first = device.record;
      await device.reset();

      const current = await accounts().current(meId);
      expect(current?.keyVersion).toBe(2);
      expect(accounts().recordView(current!, device.actor)).toEqual(
        JSON.parse(JSON.stringify(accountRecordSchemaJson(device))),
      );
      const old = await accounts().version(meId, 1);
      expect(hex(old!.signingKey)).toBe(hex(first.signingKey));
      expect(await accounts().version(meId, 3)).toBeNull();
    });

    it('keeps another server`s records: every version, the highest current', async () => {
      const uri = 'https://remote.example/users/olena';
      const actor = await t.app.get(ActorsService).upsertRemote({
        type: 'person',
        uri,
        username: 'olena',
        domain: 'remote.example',
        inboxUrl: `${uri}/inbox`,
        sharedInboxUrl: null,
        displayName: null,
        summary: null,
        iconUrl: null,
        imageUrl: null,
        publicKeyPem: null,
      });
      const input = async (keyVersion: number) =>
        accountRecordSchema.parse(
          (await newAccount(uri, keyVersion, null)).body.record,
        );
      const second = await input(2);
      const first = await input(1);
      const third = await input(3);

      const stored = await accounts().storeRemote(actor, second);
      expect(stored).toMatchObject({ keyVersion: 2, current: true });
      expect(stored.fetchedAt).toBeInstanceOf(Date);
      expect(stored.recoveryBundle).toBeNull();
      // An older version arriving later does not become the current one.
      expect(await accounts().storeRemote(actor, first)).toMatchObject({
        keyVersion: 1,
        current: false,
      });
      expect((await accounts().current(actor.id))?.keyVersion).toBe(2);

      expect(await accounts().storeRemote(actor, third)).toMatchObject({
        keyVersion: 3,
        current: true,
      });
      expect((await accounts().current(actor.id))?.keyVersion).toBe(3);
      expect((await accounts().version(actor.id, 2))?.current).toBe(false);

      // The same version again: what that server says now, and when.
      t.clock.advance(60_000);
      const replaced = await input(3);
      const again = await accounts().storeRemote(actor, replaced);
      expect(hex(again.signingKey)).toBe(hex(replaced.signingKey));
      expect(again.fetchedAt!.getTime()).toBeGreaterThan(
        stored.fetchedAt!.getTime() + 30_000,
      );
      const rows = await db.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM e2ee_accounts WHERE actor_id = $1`,
        [actor.id],
      );
      expect(Number(rows[0].n)).toBe(3);
    });
  });
});

/** A device's record as the API writes it. */
function accountRecordSchemaJson(device: Device) {
  const { record } = device;
  return {
    v: 1,
    actor: record.actor,
    keyVersion: record.keyVersion,
    signingKey: toBase64Url(record.signingKey),
    encryptionKey: toBase64Url(record.encryptionKey),
    signature: toBase64Url(record.signature),
  };
}
