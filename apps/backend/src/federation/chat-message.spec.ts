import { ChatMessage, Note, type Object as APObject } from '@fedify/vocab';
import { MESSAGE_MEDIA_TYPE } from '../e2ee/e2ee-sizes.js';
import { buildChatMessage, readChatMessage } from './chat-message.js';

const sender = { uri: 'https://a.example/users/alice' };
const recipient = { uri: 'https://b.example/users/bob' };
const message = {
  uri: 'https://a.example/e2ee/messages/0193e1c0-0000-7000-8000-000000000001',
  clientId: '0193e1c0-0000-7000-8000-000000000002',
  keyId: '0193e1c0-0000-7000-8000-000000000003',
  // The smallest padding bucket and what encrypting adds.
  ciphertext: Buffer.alloc(256 + 28, 7),
  createdAt: new Date('2026-12-16T10:00:00.123Z'),
};
const file = { id: '0193e1c0-0000-7000-8000-000000000004', size: 1024 };
const content = {
  v: 1,
  clientId: message.clientId,
  keyId: message.keyId,
  ciphertext: message.ciphertext.toString('base64url'),
  attachments: [file],
};

/** A ChatMessage as another server could send one. */
const chatMessage = (text: string, mediaType: string = MESSAGE_MEDIA_TYPE) =>
  new ChatMessage({ mediaType, content: text });

describe('a chat message between servers', () => {
  it('is read back as it was built', async () => {
    const create = buildChatMessage(message, sender, recipient, [file]);

    expect(readChatMessage(await create.getObject())).toEqual({
      v: 1,
      clientId: message.clientId,
      keyId: message.keyId,
      ciphertext: message.ciphertext,
      attachments: [file],
    });
  });

  it('names the retention a message sets, and nothing on any other', async () => {
    const changed = buildChatMessage(
      { ...message, retentionMinutes: 10_080 },
      sender,
      recipient,
      [],
    );
    const object = await changed.getObject();
    expect(JSON.parse(String(object?.content))).toMatchObject({
      retention: '7d',
    });
    expect(readChatMessage(object)?.retention).toBe(10_080);

    const plain = await buildChatMessage(
      { ...message, retentionMinutes: null },
      sender,
      recipient,
      [],
    ).getObject();
    expect(JSON.parse(String(plain?.content))).not.toHaveProperty('retention');
    expect(readChatMessage(plain)?.retention).toBeUndefined();
  });

  it('tells the chat’s retention as chosen, with when', async () => {
    const chosenAt = new Date('2026-12-18T10:00:00.000Z');
    const object = await buildChatMessage(
      { ...message, chatRetention: { minutes: 43_200, chosenAt } },
      sender,
      recipient,
      [],
    ).getObject();
    expect(JSON.parse(String(object?.content))).toMatchObject({
      chatRetention: { value: '30d', chosenAt: '2026-12-18T10:00:00.000Z' },
    });
    expect(readChatMessage(object)?.chatRetention).toEqual({
      minutes: 43_200,
      chosenAt,
    });
  });

  it('is still the message with a retention it can’t read, which it skips; so is a field it doesn’t know', () => {
    const read = readChatMessage(
      chatMessage(
        JSON.stringify({
          ...content,
          retention: '5m',
          chatRetention: { value: '2h', chosenAt: 'yesterday' },
        }),
      ),
    );
    expect(read).not.toBeNull();
    expect(read?.retention).toBeUndefined();
    expect(read?.chatRetention).toBeUndefined();
    expect(
      readChatMessage(
        chatMessage(JSON.stringify({ ...content, reactions: ['👍'] })),
      ),
    ).not.toBeNull();
  });

  it('is a Create of a ChatMessage for the one recipient, and nobody else', async () => {
    const create = buildChatMessage(message, sender, recipient, []);
    const json = (await create.toJsonLd()) as Record<string, unknown>;

    expect(json).toMatchObject({
      id: `${message.uri}#create`,
      type: 'Create',
      actor: sender.uri,
      to: recipient.uri,
      object: {
        id: message.uri,
        type: 'ChatMessage',
        attributedTo: sender.uri,
        to: recipient.uri,
        mediaType: 'application/vnd.pletyvo.e2ee-message+json',
        published: '2026-12-16T10:00:00.123Z',
      },
    });
    for (const each of [json, json.object])
      for (const field of ['cc', 'bto', 'bcc', 'audience'])
        expect(each).not.toHaveProperty(field);
  });

  it.each<[string, APObject | null]>([
    ['another media type', chatMessage(JSON.stringify(content), 'text/html')],
    ['another version', chatMessage(JSON.stringify({ ...content, v: 2 }))],
    [
      'more files than a message has',
      chatMessage(
        JSON.stringify({ ...content, attachments: Array(11).fill(file) }),
      ),
    ],
    [
      'a ciphertext that is no padded size',
      chatMessage(
        JSON.stringify({
          ...content,
          ciphertext: Buffer.alloc(300).toString('base64url'),
        }),
      ),
    ],
    ['content that is not JSON', chatMessage('<p>hello</p>')],
    [
      'another kind of object',
      new Note({
        mediaType: MESSAGE_MEDIA_TYPE,
        content: JSON.stringify(content),
      }),
    ],
    ['nothing', null],
  ])('is not read with %s', (_, object) => {
    expect(readChatMessage(object)).toBeNull();
  });

  it('is read when it is as built', () => {
    // The refusals above are of what they change, not of the rest.
    expect(
      readChatMessage(chatMessage(JSON.stringify(content))),
    ).not.toBeNull();
  });
});
