import { describe, expect, it, vi } from 'vitest'
import { colorSchemeAccount } from './accountColorScheme'
import { zatyshok, zharyna } from './themes'

/** A promise settled from the test. */
function later<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('colorSchemeAccount', () => {
  it("shows the account's scheme", async () => {
    const show = vi.fn()
    const account = colorSchemeAccount({ read: async () => 'zharyna', save: vi.fn(), show })

    await account.read()

    expect(show).toHaveBeenCalledWith(zharyna)
  })

  it('ignores a scheme this app does not have', async () => {
    const show = vi.fn()
    const account = colorSchemeAccount({ read: async () => 'neon', save: vi.fn(), show })

    await account.read()

    expect(show).not.toHaveBeenCalled()
  })

  it('shows a pick at once and saves it', async () => {
    const show = vi.fn()
    const save = vi.fn(async (id: string) => id)
    const account = colorSchemeAccount({ read: vi.fn(), save, show })

    await account.pick(zharyna, zatyshok)

    expect(show).toHaveBeenCalledWith(zharyna)
    expect(save).toHaveBeenCalledWith('zharyna')
  })

  it('keeps a pick made while the account was being read', async () => {
    const show = vi.fn()
    const reading = later<string>()
    const account = colorSchemeAccount({ read: () => reading.promise, save: async (id) => id, show })

    const read = account.read()
    await account.pick(zharyna, zatyshok)
    reading.resolve('zatyshok')
    await read

    expect(show).toHaveBeenLastCalledWith(zharyna)
  })

  it("shows the account's scheme again when a save fails", async () => {
    const show = vi.fn()
    const save = vi.fn().mockRejectedValue(new Error('offline'))
    const account = colorSchemeAccount({ read: async () => 'zatyshok', save, show })
    await account.read()

    await expect(account.pick(zharyna, zharyna)).rejects.toThrow('offline')

    expect(show).toHaveBeenLastCalledWith(zatyshok)
  })

  it('saves picks one after another, and a failed one a later pick replaced changes nothing', async () => {
    const show = vi.fn()
    const first = later<string>()
    const save = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce('zatyshok')
    const account = colorSchemeAccount({ read: vi.fn(), save, show })

    const one = account.pick(zharyna, zatyshok)
    const two = account.pick(zatyshok, zharyna)
    await Promise.resolve()
    // The second waits for the first.
    expect(save).toHaveBeenCalledTimes(1)
    first.reject(new Error('offline'))

    await expect(one).resolves.toBeUndefined()
    await two
    expect(save).toHaveBeenLastCalledWith('zatyshok')
    expect(show).toHaveBeenLastCalledWith(zatyshok)
  })
})
