import { Budget, inTurns } from './relay-budget.js';

describe('Budget', () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => vi.useRealTimers());

  it('spent() once less than 250 ms is left', () => {
    const budget = new Budget();
    expect(budget.left()).toBe(8_000);
    expect(budget.spent()).toBe(false);
    vi.advanceTimersByTime(7_750);
    expect(budget.left()).toBe(250);
    expect(budget.spent()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(budget.left()).toBe(249);
    expect(budget.spent()).toBe(true);
  });
});

describe('inTurns', () => {
  it('inTurns runs atOnce at a time and keeps order', async () => {
    let running = 0;
    let most = 0;
    const started: number[] = [];
    const results = await inTurns([1, 2, 3, 4, 5], 2, async (item) => {
      started.push(item);
      running++;
      most = Math.max(most, running);
      // The later of a turn ends first: order still follows the items.
      await new Promise((resolve) => setTimeout(resolve, 10 - item));
      running--;
      return item * 10;
    });
    expect(results).toEqual([10, 20, 30, 40, 50]);
    expect(most).toBe(2);
    expect(started).toEqual([1, 2, 3, 4, 5]);
  });
});
