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

/** A synchronizer with stubs; `signIn` is the sign-in it is in. */
function setUp(deps: { read?: () => Promise<string>; save?: (id: string) => Promise<string> } = {}) {
  const state = { signIn: 1 }
  const show = vi.fn()
  const saved = vi.fn()
  const read = vi.fn(deps.read ?? (async () => 'zatyshok'))
  const save = vi.fn(deps.save ?? (async (id: string) => id))
  const account = colorSchemeAccount({ read, save, show, saved, session: () => state.signIn })
  return { account, show, saved, read, save, state }
}

describe('colorSchemeAccount', () => {
  it("shows the account's scheme", async () => {
    const { account, show } = setUp({ read: async () => 'zharyna' })

    await account.read()

    expect(show).toHaveBeenCalledWith(zharyna)
  })

  it('ignores a scheme this app does not have', async () => {
    const { account, show } = setUp({ read: async () => 'neon' })

    await account.read()

    expect(show).not.toHaveBeenCalled()
  })

  it('shows a pick at once, saves it, and tells the other tabs once saved', async () => {
    const { account, show, save, saved } = setUp()

    await account.pick(zharyna, zatyshok)

    expect(show).toHaveBeenCalledWith(zharyna)
    expect(save).toHaveBeenCalledWith('zharyna')
    expect(saved).toHaveBeenCalledWith(zharyna)
  })

  it('keeps a pick made while the account was being read', async () => {
    const reading = later<string>()
    const { account, show } = setUp({ read: () => reading.promise })

    const read = account.read()
    await account.pick(zharyna, zatyshok)
    reading.resolve('zatyshok')
    await read

    expect(show).toHaveBeenLastCalledWith(zharyna)
  })

  it('drops the answer of a read a later read overtook', async () => {
    const first = later<string>()
    const second = later<string>()
    const { account, show, read } = setUp()
    read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    const one = account.read()
    const two = account.read()
    second.resolve('zharyna')
    await two
    first.resolve('zatyshok')
    await one

    expect(show).toHaveBeenCalledTimes(1)
    expect(show).toHaveBeenLastCalledWith(zharyna)
  })

  it('does not read while a pick is being saved', async () => {
    const saving = later<string>()
    const { account, show, read } = setUp({ save: () => saving.promise })

    const pick = account.pick(zharyna, zatyshok)
    await account.read()
    saving.resolve('zharyna')
    await pick

    expect(read).not.toHaveBeenCalled()
    expect(show).toHaveBeenLastCalledWith(zharyna)
  })

  it("shows the account's scheme again when a save fails", async () => {
    const { account, show, read } = setUp({ save: async () => Promise.reject(new Error('offline')) })
    await account.read()

    await expect(account.pick(zharyna, zatyshok)).rejects.toThrow('offline')

    expect(read).toHaveBeenCalledTimes(2)
    expect(show).toHaveBeenLastCalledWith(zatyshok)
  })

  it('keeps a pick whose save got through though its answer was lost', async () => {
    const { account, show, read } = setUp({ save: async () => Promise.reject(new Error('timeout')) })
    read.mockResolvedValue('zharyna')

    await expect(account.pick(zharyna, zatyshok)).resolves.toBeUndefined()

    expect(show).toHaveBeenLastCalledWith(zharyna)
  })

  it('goes back to what it showed when neither the save nor a read gets through', async () => {
    const { account, show, read } = setUp({ save: async () => Promise.reject(new Error('offline')) })
    read.mockRejectedValue(new Error('offline'))

    await expect(account.pick(zharyna, zatyshok)).rejects.toThrow('offline')

    expect(show).toHaveBeenLastCalledWith(zatyshok)
  })

  it('saves picks one after another, and a failed one a later pick replaced changes nothing', async () => {
    const first = later<string>()
    const { account, show, save, read } = setUp()
    save.mockReturnValueOnce(first.promise).mockResolvedValueOnce('zatyshok')

    const one = account.pick(zharyna, zatyshok)
    const two = account.pick(zatyshok, zharyna)
    await Promise.resolve()
    // The second waits for the first.
    expect(save).toHaveBeenCalledTimes(1)
    first.reject(new Error('offline'))

    await expect(one).resolves.toBeUndefined()
    await two
    expect(read).not.toHaveBeenCalled()
    expect(save).toHaveBeenLastCalledWith('zatyshok')
    expect(show).toHaveBeenLastCalledWith(zatyshok)
  })

  it('does not send a pick queued in one sign-in once another began', async () => {
    const first = later<string>()
    const { account, save, saved, state } = setUp()
    save.mockReturnValueOnce(first.promise)

    const one = account.pick(zharyna, zatyshok)
    const two = account.pick(zatyshok, zharyna)
    await Promise.resolve()
    // The first is on its way; the second still waits for it.
    state.signIn = 2
    first.resolve('zharyna')
    await Promise.all([one, two])

    expect(save).toHaveBeenCalledTimes(1)
    expect(saved).not.toHaveBeenCalled()
  })

  it('drops a read answered after another sign-in began', async () => {
    const reading = later<string>()
    const { account, show, state } = setUp({ read: () => reading.promise })

    const read = account.read()
    state.signIn = 2
    reading.resolve('zharyna')
    await read

    expect(show).not.toHaveBeenCalled()
  })

  it("shows another tab's saved pick, and goes back to it when a save here fails", async () => {
    const { account, show, read } = setUp({ save: async () => Promise.reject(new Error('offline')) })
    read.mockRejectedValue(new Error('offline'))
    await account.read().catch(() => undefined)

    account.heard(zharyna)
    expect(show).toHaveBeenLastCalledWith(zharyna)

    await expect(account.pick(zatyshok, zharyna)).rejects.toThrow('offline')
    expect(show).toHaveBeenLastCalledWith(zharyna)
  })

  it("leaves another tab's pick to this tab's own save in flight", async () => {
    const saving = later<string>()
    const { account, show } = setUp({ save: () => saving.promise })

    const pick = account.pick(zharyna, zatyshok)
    account.heard(zatyshok)
    expect(show).toHaveBeenLastCalledWith(zharyna)
    saving.resolve('zharyna')
    await pick

    expect(show).toHaveBeenLastCalledWith(zharyna)
  })
})
