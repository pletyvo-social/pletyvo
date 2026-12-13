import { FriendActivityChain } from './friend-activities.js';

/** A sending that runs until `finish()`, noting when it starts and ends. */
function sending(name: string, log: string[]) {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const send = async () => {
    log.push(`${name} started`);
    await finished;
    log.push(`${name} done`);
  };
  return { send, finish };
}

describe('FriendActivityChain', () => {
  it('runs what a pair sends one at a time, in the order it came, either way round', async () => {
    const chain = new FriendActivityChain();
    const log: string[] = [];
    const first = sending('first', log);
    const second = sending('second', log);
    const one = chain.run('a', 'b', first.send);
    const two = chain.run('b', 'a', second.send);
    await new Promise((resolve) => setImmediate(resolve));
    expect(log).toEqual(['first started']);

    first.finish();
    second.finish();
    await Promise.all([one, two]);
    expect(log).toEqual([
      'first started',
      'first done',
      'second started',
      'second done',
    ]);
  });

  it('lets other pairs go meanwhile', async () => {
    const chain = new FriendActivityChain();
    const log: string[] = [];
    const held = sending('held', log);
    const other = sending('other', log);
    const running = chain.run('a', 'b', held.send);
    other.finish();
    await chain.run('a', 'c', other.send);
    expect(log).toEqual(['held started', 'other started', 'other done']);
    held.finish();
    await running;
  });

  it('runs the next sending after one that throws', async () => {
    const chain = new FriendActivityChain();
    const failed = chain.run('a', 'b', () => Promise.reject(new Error('down')));
    const next = vi.fn(() => Promise.resolve());
    const after = chain.run('a', 'b', next);
    await expect(failed).rejects.toThrow('down');
    await after;
    expect(next).toHaveBeenCalledOnce();
  });
});
