import { randomUUID } from 'node:crypto';
import { catchUpPageSchema } from './e2ee-federation.schemas.js';

describe('a catch-up page', () => {
  it('is read with a retention this server can’t read, which is left to each message', () => {
    const page = catchUpPageSchema.safeParse({
      v: 1,
      accepted: true,
      items: [
        {
          cursor: 'm1',
          uri: 'https://b.example/e2ee/messages/m1',
          clientId: randomUUID(),
          keyId: randomUUID(),
          ciphertext: Buffer.alloc(284, 7).toString('base64url'),
          attachments: [],
          deleted: false,
          retention: '2h',
        },
      ],
      chatRetention: { value: '2h', chosenAt: '2026-12-18T10:00:00.000Z' },
      next: null,
    });
    expect(page.success).toBe(true);
  });
});
