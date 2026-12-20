import { EmojiReact, Undo } from '@fedify/vocab';
import { reactionActivities } from './reaction-federation.js';

const actorUri = new URL('https://a.example/users/olena');
const comment = 'https://b.example/notes/1';
const author = new URL('https://b.example/users/bo');
const undoId = new URL('https://a.example/users/olena#undos/m1');
const reaction = 'https://a.example/users/olena#reactions/r2';
const replaced = 'https://a.example/users/olena#reactions/r1';

describe('a reaction to a comment on another server', () => {
  it('goes as an EmojiReact of the comment, for its author, with the emoji', async () => {
    const [react, ...rest] = reactionActivities('reacted', {
      event: { emoji: '🔥', uri: reaction },
      actorUri,
      comment,
      author,
      undoId,
    });

    expect(rest).toEqual([]);
    expect(react).toBeInstanceOf(EmojiReact);
    expect(react.id?.href).toBe(reaction);
    expect(react.actorId?.href).toBe(actorUri.href);
    expect(react.objectId?.href).toBe(comment);
    expect(react.toIds.map((id) => id.href)).toEqual([author.href]);
    expect((react as EmojiReact).content?.toString()).toBe('🔥');
  });

  it('takes the one it replaces back first', async () => {
    const [undo, react] = reactionActivities('reacted', {
      event: { emoji: '😂', uri: reaction, replacedUri: replaced },
      actorUri,
      comment,
      author,
      undoId,
    });

    expect(undo).toBeInstanceOf(Undo);
    expect(undo.id?.href).toBe(undoId.href);
    const undone = await undo.getObject();
    expect(undone).toBeInstanceOf(EmojiReact);
    expect(undone?.id?.href).toBe(replaced);
    expect((undone as EmojiReact).objectId?.href).toBe(comment);
    expect(react.id?.href).toBe(reaction);
  });

  it('is taken back with an Undo of its EmojiReact', async () => {
    const [undo, ...rest] = reactionActivities('unreacted', {
      event: { emoji: '🔥', uri: reaction },
      actorUri,
      comment,
      author,
      undoId,
    });

    expect(rest).toEqual([]);
    expect(undo).toBeInstanceOf(Undo);
    expect(undo.toIds.map((id) => id.href)).toEqual([author.href]);
    const undone = (await undo.getObject()) as EmojiReact;
    expect(undone.id?.href).toBe(reaction);
    expect(undone.content?.toString()).toBe('🔥');
  });
});
