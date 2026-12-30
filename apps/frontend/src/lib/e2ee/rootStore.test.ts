import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rootStore } from './rootStore'

const OLENA = 'https://a.example/users/olena'
const TARAS = 'https://a.example/users/taras'
const { confirm, read, removeAll, removeOthers, write } = rootStore
const root = Uint8Array.from({ length: 32 }, (_, i) => i)

afterEach(async () => {
  vi.restoreAllMocks()
  await removeAll()
})

describe('rootStore', () => {
  it('keeps the root sealed under a key that cannot be exported', async () => {
    const generate = vi.spyOn(crypto.subtle, 'generateKey')
    await write({ actor: OLENA, keyVersion: 1, root, recoveryConfirmed: false })
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ name: 'AES-GCM' }), false, ['encrypt', 'decrypt'])
    expect(await read(OLENA)).toEqual({ actor: OLENA, keyVersion: 1, root, recoveryConfirmed: false })
  })

  it('never stores the root as it is', async () => {
    await write({ actor: OLENA, keyVersion: 1, root, recoveryConfirmed: true })
    const raw = await new Promise<unknown>((resolve) => {
      const request = indexedDB.open('pletyvo-e2ee', 1)
      request.onsuccess = () => {
        const get = request.result.transaction('roots').objectStore('roots').get(OLENA)
        get.onsuccess = () => {
          resolve(get.result)
          request.result.close()
        }
      }
    })
    const sealed = new Uint8Array((raw as { sealed: ArrayBuffer }).sealed)
    expect(sealed.length).toBe(32 + 16)
    expect([...sealed.subarray(0, 32)]).not.toEqual([...root])
  })

  it('notes the confirmed recovery key, for the key version it was made for only', async () => {
    await write({ actor: OLENA, keyVersion: 2, root, recoveryConfirmed: false })
    await confirm(OLENA, 1, true)
    expect((await read(OLENA))?.recoveryConfirmed).toBe(false)
    await confirm(OLENA, 2, true)
    expect((await read(OLENA))?.recoveryConfirmed).toBe(true)
  })

  it('has no root for an account it never kept one for', async () => {
    expect(await read(TARAS)).toBeNull()
  })

  it("removes other accounts' roots, and all of them on a sign-out", async () => {
    await write({ actor: OLENA, keyVersion: 1, root, recoveryConfirmed: true })
    await write({ actor: TARAS, keyVersion: 1, root, recoveryConfirmed: true })
    await removeOthers(TARAS)
    expect(await read(OLENA)).toBeNull()
    expect(await read(TARAS)).not.toBeNull()
    await removeAll()
    expect(await read(TARAS)).toBeNull()
  })
})
