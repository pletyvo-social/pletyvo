import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settleWithin } from './settleWithin'

describe('settleWithin', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** Whether `promise` has settled once pending callbacks have run. */
  async function settled(promise: Promise<unknown>): Promise<boolean> {
    let done = false
    void promise.then(() => (done = true))
    await vi.advanceTimersByTimeAsync(0)
    return done
  }

  it('resolves as soon as the work finishes, without waiting for the deadline', async () => {
    let finish = () => {}
    const work = new Promise<void>((resolve) => (finish = resolve))
    const waiting = settleWithin(work, 3000)
    expect(await settled(waiting)).toBe(false)
    finish()
    expect(await settled(waiting)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('resolves, not rejects, when the work fails', async () => {
    await expect(settleWithin(Promise.reject(new Error('offline')), 3000)).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives up on work that never settles once the deadline passes', async () => {
    const waiting = settleWithin(new Promise(() => {}), 3000)
    await vi.advanceTimersByTimeAsync(2999)
    expect(await settled(waiting)).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await settled(waiting)).toBe(true)
  })
})
