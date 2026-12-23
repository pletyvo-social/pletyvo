/**
 * Runs work on the same thing one at a time, in the order it was asked for,
 * in this process; work on different things runs side by side. For what
 * can't hold a database lock, as it waits for another server.
 */
export class KeyedTurns {
  private readonly last = new Map<string, Promise<unknown>>();

  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.last.get(key) ?? Promise.resolve();
    // After it whether it failed or not: its failure is its caller's.
    const mine = before.then(work, work);
    this.last.set(key, mine);
    try {
      return await mine;
    } finally {
      if (this.last.get(key) === mine) this.last.delete(key);
    }
  }
}
