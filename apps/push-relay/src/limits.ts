const MINUTE_MS = 60_000;

/** Lets so many things a minute through for each name, such as a phone. */
export class MinuteLimit {
  readonly #max: number;
  readonly #counts = new Map<string, number>();
  #since = 0;

  constructor(max: number) {
    this.#max = max;
  }

  /** Counts one more for `name` at `now` (milliseconds): 0 lets it through, else it's how many seconds to wait. */
  wait(name: string, now: number): number {
    const passed = now - this.#since;
    // Below zero when the clock was set back.
    if (passed < 0 || passed >= MINUTE_MS) {
      this.#counts.clear();
      this.#since = now;
    }
    const count = (this.#counts.get(name) ?? 0) + 1;
    this.#counts.set(name, count);
    if (count <= this.#max) return 0;
    return Math.ceil((this.#since + MINUTE_MS - now) / 1000);
  }
}
