import { KeyedTurns } from './keyed-turns.js';

describe('KeyedTurns', () => {
  it('runs work on one thing in order, after a failure too, and on others at once', async () => {
    const turns = new KeyedTurns();
    const done: string[] = [];
    let release = () => {};
    const first = turns.run('a', async () => {
      await new Promise<void>((resolve) => (release = resolve));
      done.push('first');
      throw new Error('failed');
    });
    const second = turns.run('a', async () => done.push('second'));
    await turns.run('b', async () => done.push('other'));
    expect(done).toEqual(['other']);
    release();
    await expect(first).rejects.toThrow('failed');
    await second;
    expect(done).toEqual(['other', 'first', 'second']);
  });
});
