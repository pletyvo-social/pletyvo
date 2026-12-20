import { EmojiReact, Undo } from '@fedify/vocab';
import { MESSAGE_MEDIA_TYPE } from '../e2ee/e2ee-sizes.js';
import {
  buildMessageReaction,
  buildMessageUnreaction,
  readMessageReaction,
} from './message-reaction.js';

const reactor = { uri: 'https://a.example/users/alice' };
const recipient = { uri: 'https://b.example/users/bob' };
const messageUri =
  'https://b.example/e2ee/messages/0193e1c0-0000-7000-8000-000000000001';
const reaction = {
  uri: 'https://a.example/e2ee/reactions/0193e1c0-0000-7000-8000-000000000005',
  keyId: '0193e1c0-0000-7000-8000-000000000003',
  ciphertext: Buffer.alloc(284, 9),
  publishedAt: new Date('2026-12-20T10:00:00.123Z'),
};

const react = (content: unknown, mediaType = MESSAGE_MEDIA_TYPE) =>
  new EmojiReact({
    mediaType,
    content: typeof content === 'string' ? content : JSON.stringify(content),
  });

describe('a reaction to a message between servers', () => {
  it('is read back as it was built', () => {
    const built = buildMessageReaction(
      reaction,
      messageUri,
      reactor,
      recipient,
    );
    expect(built.id?.href).toBe(reaction.uri);
    expect(built.objectId?.href).toBe(messageUri);
    expect(built.actorId?.href).toBe(reactor.uri);
    expect(built.published?.epochMilliseconds).toBe(
      reaction.publishedAt.getTime(),
    );
    expect(readMessageReaction(built)).toEqual({
      v: 1,
      keyId: reaction.keyId,
      ciphertext: reaction.ciphertext,
    });
  });

  it('goes to the other person alone', () => {
    const built = buildMessageReaction(
      reaction,
      messageUri,
      reactor,
      recipient,
    );
    expect(built.toIds.map((id) => id.href)).toEqual([recipient.uri]);
    expect(built.ccIds).toEqual([]);
  });

  it('is taken back by an Undo that names it and its message', async () => {
    const at = new Date('2026-12-20T11:00:00.000Z');
    const undo = buildMessageUnreaction(
      reaction.uri,
      messageUri,
      reactor,
      recipient,
      at,
    );
    expect(undo).toBeInstanceOf(Undo);
    expect(undo.id?.href).toBe(`${reaction.uri}#undo`);
    expect(undo.toIds.map((id) => id.href)).toEqual([recipient.uri]);
    expect(undo.published?.epochMilliseconds).toBe(at.getTime());
    const object = await undo.getObject();
    expect(object).toBeInstanceOf(EmojiReact);
    expect(object?.id?.href).toBe(reaction.uri);
    expect((object as EmojiReact).objectId?.href).toBe(messageUri);
  });

  it('is none when it is not what a Pletyvo server writes', () => {
    const content = {
      v: 1,
      keyId: reaction.keyId,
      ciphertext: reaction.ciphertext.toString('base64url'),
    };
    expect(readMessageReaction(react(content))).not.toBeNull();
    expect(
      readMessageReaction(
        react({
          ...content,
          ciphertext: Buffer.alloc(283).toString('base64url'),
        }),
      ),
    ).toBeNull();
    expect(readMessageReaction(react({ ...content, v: 2 }))).toBeNull();
    expect(
      readMessageReaction(react({ ...content, keyId: undefined })),
    ).toBeNull();
    expect(readMessageReaction(react(content, 'text/plain'))).toBeNull();
    expect(readMessageReaction(react('👍', 'text/plain'))).toBeNull();
    expect(readMessageReaction(react('not json'))).toBeNull();
  });
});
