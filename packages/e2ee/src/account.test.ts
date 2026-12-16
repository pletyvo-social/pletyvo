import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';
import {
  accountRecordFromJson,
  accountRecordToJson,
  buildAccountRecord,
  deriveAccountKeys,
  generateRootSecret,
  hybridSign,
  hybridVerify,
  verifyAccountRecord,
} from './account.js';
import { toBase64Url, utf8 } from './bytes.js';
import { codeOf, counting, flip, hex, unhex } from './testing.js';
import vectors from './vectors.json' with { type: 'json' };

const ALICE = 'https://a.example/users/alice';
const root = counting(32);
const keys = deriveAccountKeys(root);

describe('account keys', () => {
  it('come from the root secret alone', () => {
    const again = deriveAccountKeys(root);
    expect(again.signing.publicKey).toEqual(keys.signing.publicKey);
    expect(again.encryption.publicKey).toEqual(keys.encryption.publicKey);
    expect(again.trustKey).toEqual(keys.trustKey);

    const other = deriveAccountKeys(counting(32, 1));
    expect(other.signing.publicKey).not.toEqual(keys.signing.publicKey);
    expect(other.encryption.publicKey).not.toEqual(keys.encryption.publicKey);
    expect(other.trustKey).not.toEqual(keys.trustKey);
  });

  it('have the sizes the server checks', () => {
    expect(keys.signing.publicKey).toHaveLength(1984);
    expect(keys.encryption.publicKey).toHaveLength(1216);
    expect(keys.trustKey).toHaveLength(32);
  });

  it('use a different secret for each purpose', () => {
    const secrets = [
      hex(keys.signing.ed25519Secret),
      hex(keys.signing.mlDsaSecret.slice(0, 32)),
      hex(keys.encryption.secretKey.slice(0, 32)),
      hex(keys.trustKey),
      hex(root),
    ];
    expect(new Set(secrets).size).toBe(secrets.length);
  });

  it('need a 32-byte root, and a new root is random', async () => {
    expect(await codeOf(() => deriveAccountKeys(counting(31)))).toBe(
      'invalid_input',
    );
    expect(generateRootSecret()).toHaveLength(32);
    expect(generateRootSecret()).not.toEqual(generateRootSecret());
  });

  it('match the fixed vector', () => {
    expect(vectors.account.root).toBe(hex(root));
    expect(hex(sha256(keys.signing.publicKey))).toBe(
      vectors.account.signingKeySha256,
    );
    expect(hex(sha256(keys.encryption.publicKey))).toBe(
      vectors.account.encryptionKeySha256,
    );
  });
});

describe('hybrid signature', () => {
  const message = utf8('sign me');
  const signature = hybridSign(keys, message);
  const publicKey = keys.signing.publicKey;

  it('is an Ed25519 signature followed by an ML-DSA-65 one', () => {
    expect(signature).toHaveLength(64 + 3309);
    expect(hybridVerify(publicKey, message, signature)).toBe(true);
  });

  it('fails when the Ed25519 half of the signature is changed', () => {
    expect(hybridVerify(publicKey, message, flip(signature, 10))).toBe(false);
  });

  it('fails when the ML-DSA half of the signature is changed', () => {
    expect(hybridVerify(publicKey, message, flip(signature, 64 + 10))).toBe(
      false,
    );
  });

  it('fails for another message', () => {
    expect(hybridVerify(publicKey, utf8('sign mf'), signature)).toBe(false);
  });

  it('fails when the Ed25519 half of the public key is another key', () => {
    const other = deriveAccountKeys(counting(32, 1)).signing.publicKey;
    const mixed = publicKey.slice();
    mixed.set(other.subarray(0, 32), 0);
    expect(hybridVerify(mixed, message, signature)).toBe(false);
  });

  it('fails when the ML-DSA half of the public key is another key', () => {
    const other = deriveAccountKeys(counting(32, 1)).signing.publicKey;
    const mixed = publicKey.slice();
    mixed.set(other.subarray(32), 32);
    expect(hybridVerify(mixed, message, signature)).toBe(false);
  });

  it('fails, without throwing, for keys and signatures of the wrong size or shape', () => {
    expect(hybridVerify(publicKey.slice(1), message, signature)).toBe(false);
    expect(hybridVerify(publicKey, message, signature.slice(1))).toBe(false);
    expect(hybridVerify(flip(publicKey, 0), message, signature)).toBe(false);
    expect(hybridVerify(new Uint8Array(1984), message, signature)).toBe(false);
  });
});

describe('account record', () => {
  const record = buildAccountRecord(keys, ALICE, 1);

  it('carries the public keys and verifies', () => {
    expect(record).toMatchObject({ v: 1, actor: ALICE, keyVersion: 1 });
    expect(record.signingKey).toEqual(keys.signing.publicKey);
    expect(record.encryptionKey).toEqual(keys.encryption.publicKey);
    expect(record.signature).toHaveLength(3373);
    expect(verifyAccountRecord(record)).toBe(true);
  });

  it('stops verifying when anything in it changes', () => {
    const other = deriveAccountKeys(counting(32, 1));
    expect(
      verifyAccountRecord({ ...record, actor: 'https://a.example/users/eve' }),
    ).toBe(false);
    expect(verifyAccountRecord({ ...record, keyVersion: 2 })).toBe(false);
    expect(
      verifyAccountRecord({
        ...record,
        encryptionKey: other.encryption.publicKey,
      }),
    ).toBe(false);
    expect(
      verifyAccountRecord({ ...record, signingKey: other.signing.publicKey }),
    ).toBe(false);
    expect(
      verifyAccountRecord({ ...record, signature: flip(record.signature, 0) }),
    ).toBe(false);
  });

  it('wants a key version from 1 up and an actor', async () => {
    expect(await codeOf(() => buildAccountRecord(keys, ALICE, 0))).toBe(
      'invalid_input',
    );
    expect(await codeOf(() => buildAccountRecord(keys, ALICE, 1.5))).toBe(
      'invalid_input',
    );
    expect(await codeOf(() => buildAccountRecord(keys, '', 1))).toBe(
      'invalid_input',
    );
  });

  it('goes through JSON with its bytes as base64url', () => {
    const json = accountRecordToJson(record);
    expect(json).toEqual({
      v: 1,
      actor: ALICE,
      keyVersion: 1,
      signingKey: toBase64Url(record.signingKey),
      encryptionKey: toBase64Url(record.encryptionKey),
      signature: toBase64Url(record.signature),
    });
    expect(accountRecordFromJson(JSON.parse(JSON.stringify(json)))).toEqual(
      record,
    );
  });

  it('refuses JSON of another version or the wrong shape', async () => {
    const json = accountRecordToJson(record);
    expect(await codeOf(() => accountRecordFromJson({ ...json, v: 2 }))).toBe(
      'unsupported_version',
    );
    const short = toBase64Url(record.signingKey.slice(1));
    for (const wrong of [
      { ...json, signingKey: short },
      { ...json, encryptionKey: `${json.encryptionKey}A` },
      { ...json, signature: 'a+b' },
      { ...json, keyVersion: 0 },
      { ...json, keyVersion: '1' },
      { ...json, actor: 7 },
      { ...json, v: undefined },
      null,
      'record',
    ])
      expect(await codeOf(() => accountRecordFromJson(wrong))).toBe(
        'record_invalid',
      );
  });

  it('verifies the stored record of the fixed vector', () => {
    const stored = accountRecordFromJson(vectors.account.record);
    expect(stored.actor).toBe(ALICE);
    expect(stored.signingKey).toEqual(keys.signing.publicKey);
    expect(verifyAccountRecord(stored)).toBe(true);
    expect(unhex(vectors.account.root)).toEqual(root);
  });
});
