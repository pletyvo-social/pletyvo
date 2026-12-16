import { describe, expect, it } from 'vitest';
import { fromBase64Url } from './bytes.js';
import { openRoot, sealRoot } from './recovery.js';
import { codeOf, counting, flip, hex, unhex } from './testing.js';
import vectors from './vectors.json' with { type: 'json' };

const ALICE = 'https://a.example/users/alice';
const root = counting(32);
const recoveryKey = counting(32, 0xff, -1);

describe('sealed root', () => {
  it('opens with the recovery key it was sealed with', async () => {
    const sealed = await sealRoot(root, recoveryKey, ALICE, 1);
    expect(sealed.salt).toHaveLength(16);
    expect(sealed.bundle).toHaveLength(60);
    expect(await openRoot(sealed, recoveryKey, ALICE, 1)).toEqual(root);
  });

  it('is sealed with a new salt each time', async () => {
    const one = await sealRoot(root, recoveryKey, ALICE, 1);
    const two = await sealRoot(root, recoveryKey, ALICE, 1);
    expect(one.salt).not.toEqual(two.salt);
    expect(one.bundle).not.toEqual(two.bundle);
  });

  it('does not hold the root in the clear', async () => {
    const { bundle } = await sealRoot(root, recoveryKey, ALICE, 1);
    expect(hex(bundle)).not.toContain(hex(root.slice(0, 8)));
  });

  it('stays shut for another recovery key, actor, key version, salt or a changed byte', async () => {
    const sealed = await sealRoot(root, recoveryKey, ALICE, 1);
    const wrong = 'recovery_key_wrong';
    expect(await codeOf(() => openRoot(sealed, counting(32), ALICE, 1))).toBe(
      wrong,
    );
    expect(
      await codeOf(() =>
        openRoot(sealed, recoveryKey, 'https://a.example/users/eve', 1),
      ),
    ).toBe(wrong);
    expect(await codeOf(() => openRoot(sealed, recoveryKey, ALICE, 2))).toBe(
      wrong,
    );
    expect(
      await codeOf(() =>
        openRoot(
          { ...sealed, salt: flip(sealed.salt, 0) },
          recoveryKey,
          ALICE,
          1,
        ),
      ),
    ).toBe(wrong);
    expect(
      await codeOf(() =>
        openRoot(
          { ...sealed, bundle: flip(sealed.bundle, 30) },
          recoveryKey,
          ALICE,
          1,
        ),
      ),
    ).toBe(wrong);
  });

  it('wants a 32-byte root and recovery key, and whole parts', async () => {
    const sealed = await sealRoot(root, recoveryKey, ALICE, 1);
    expect(
      await codeOf(() => sealRoot(counting(31), recoveryKey, ALICE, 1)),
    ).toBe('invalid_input');
    expect(await codeOf(() => sealRoot(root, counting(31), ALICE, 1))).toBe(
      'invalid_input',
    );
    expect(
      await codeOf(() =>
        openRoot(
          { ...sealed, bundle: sealed.bundle.slice(1) },
          recoveryKey,
          ALICE,
          1,
        ),
      ),
    ).toBe('recovery_key_wrong');
  });

  it('opens the stored bundle of the fixed vector', async () => {
    const stored = vectors.sealedRoot;
    const opened = await openRoot(
      {
        salt: fromBase64Url(stored.salt),
        bundle: fromBase64Url(stored.bundle),
      },
      unhex(stored.recoveryKey),
      stored.actor,
      stored.keyVersion,
    );
    expect(opened).toEqual(unhex(stored.root));
    expect(opened).toEqual(root);
  });
});
