import * as e2ee from '@pletyvo/e2ee';
import * as sizes from './e2ee-sizes.js';

// The server runs none of the package's code, so it keeps its own copy of
// the sizes it checks. This is what keeps the two from drifting apart.
describe('the sizes the server checks', () => {
  const own = [
    'MAX_ATTACHMENT_BYTES',
    'MIN_ATTACHMENT_BYTES',
    'FILE_MAGIC_HEX',
  ];
  const shared = Object.keys(sizes).filter((name) => !own.includes(name));

  it('are the ones the plan names', () => {
    expect(shared.sort()).toEqual(
      [
        'E2EE_VERSION',
        'SIGNING_KEY_BYTES',
        'ENCRYPTION_KEY_BYTES',
        'SIGNATURE_BYTES',
        'KEM_CIPHERTEXT_BYTES',
        'WRAPPED_KEY_BYTES',
        'RECOVERY_SALT_BYTES',
        'RECOVERY_BUNDLE_BYTES',
        'TRUST_MARK_BYTES',
        'PADDING_BUCKETS',
        'MESSAGE_OVERHEAD_BYTES',
        'MAX_MESSAGE_CIPHERTEXT_BYTES',
        'REACTION_CIPHERTEXT_BYTES',
        'MAX_ENVELOPE_JSON_BYTES',
        'MAX_ATTACHMENTS',
        'REQUEST_MESSAGE_LIMIT',
        'MESSAGE_MEDIA_TYPE',
        'MAX_GROUP_MEMBERS',
        'GROUP_SIGNED_OVERHEAD_BYTES',
        'GROUP_REACTION_CIPHERTEXT_BYTES',
        'GROUP_PROFILE_BYTES',
        'GROUP_INVITE_PROFILE_BYTES',
      ].sort(),
    );
  });

  it.each(shared)('%s is what the devices use', (name) => {
    const theirs = (e2ee as Record<string, unknown>)[name];
    expect(theirs).toBeDefined();
    expect((sizes as Record<string, unknown>)[name]).toEqual(theirs);
  });

  it('the largest file is the largest the devices make', () => {
    expect(sizes.MAX_ATTACHMENT_BYTES).toBe(e2ee.MAX_ENCRYPTED_FILE_BYTES);
    expect(sizes.MAX_ATTACHMENT_BYTES).toBe(26220812);
  });

  it('the smallest file is an empty one, encrypted', () => {
    expect(sizes.MIN_ATTACHMENT_BYTES).toBe(e2ee.encryptedFileSize(0));
    expect(sizes.MIN_ATTACHMENT_BYTES).toBe(28);
  });

  it('a file starts with the bytes the devices write first', () => {
    expect(sizes.FILE_MAGIC_HEX).toBe(
      Buffer.from(e2ee.FILE_MAGIC).toString('hex'),
    );
    expect(sizes.FILE_MAGIC_HEX).toBe('504c545601');
  });
});
