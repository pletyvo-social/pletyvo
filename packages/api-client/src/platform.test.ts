import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Platform } from './platform'

/** The module as at the start of the app: nothing handed in yet. */
const fresh = () => import('./platform')
const mine = { server: () => 'https://a.example' } as Platform

describe('the platform', () => {
  beforeEach(() => void vi.resetModules())

  it('is the one handed in, and says so when none was', async () => {
    const { platform, setPlatform } = await fresh()
    expect(() => platform()).toThrow(/setPlatform/)
    setPlatform(mine)
    expect(platform()).toBe(mine)
  })

  it('starts what listens from the start once it is there: at once if it is already', async () => {
    const { setPlatform, whenPlatform } = await fresh()
    const early = vi.fn()
    whenPlatform(early)
    expect(early).not.toHaveBeenCalled()
    setPlatform(mine)
    expect(early).toHaveBeenCalledExactlyOnceWith(mine)
    const late = vi.fn()
    whenPlatform(late)
    expect(late).toHaveBeenCalledExactlyOnceWith(mine)
    // Handed in once more (tests do): what listens already does not listen twice.
    setPlatform({ ...mine })
    expect(early).toHaveBeenCalledTimes(1)
  })

  it('runs work of one name one after another within the app', async () => {
    const { aloneHere } = await fresh()
    const alone = aloneHere()
    const ran: number[] = []
    const work = (n: number, ms: number) => () => new Promise<void>((resolve) => setTimeout(() => (ran.push(n), resolve()), ms))
    await Promise.all([alone('a', work(1, 5)), alone('a', work(2, 0)), alone('b', work(3, 0))])
    expect(ran).toEqual([3, 1, 2])
  })

  it('lets nothing in between while others still wait', async () => {
    const { aloneHere } = await fresh()
    const alone = aloneHere()
    let running = 0
    let most = 0
    const work = async () => {
      most = Math.max(most, ++running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running--
    }
    const first = alone('a', work)
    const second = alone('a', work)
    await first
    await new Promise((resolve) => setTimeout(resolve))
    // The second runs now: this one is after it.
    await Promise.all([second, alone('a', work)])
    expect(most).toBe(1)
  })

  it('starts work at once while no other of its name runs, also after others did', async () => {
    const { aloneHere } = await fresh()
    const alone = aloneHere()
    const work = vi.fn(async () => undefined)
    const first = alone('a', work)
    expect(work).toHaveBeenCalledTimes(1)
    await first
    await alone('a', () => Promise.reject(new Error('refused'))).catch(() => undefined)
    // What cleans up after them has run by then.
    await new Promise((resolve) => setTimeout(resolve))
    void alone('a', work)
    expect(work).toHaveBeenCalledTimes(2)
  })
})
