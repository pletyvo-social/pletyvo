import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { confirmRecovery, readRoot, removeAllRoots, removeOtherRoots, writeRoot } from './rootStore'

const OLENA = 'https://a.example/users/olena'
const TARAS = 'https://a.example/users/taras'
const root = Uint8Array.from({ length: 32 }, (_, i) => i)

afterEach(async () => {
  vi.restoreAllMocks()
  await removeAllRoots()
})

describe('rootStore', () => {
  it('keeps the root sealed under a key that cannot be exported', async () => {
    const generate = vi.spyOn(crypto.subtle, 'generateKey')
    await writeRoot({ actor: OLENA, keyVersion: 1, root, recoveryConfirmed: false })
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ name: 'AES-GCM' }), false, ['encrypt', 'decrypt'])
    expect(await readRoot(OLENA)).toEqual({ actor: OLENA, keyVersion: 1, root, recoveryConfirmed: false })
  })

  it('never stores the root as it is', async () => {
    await writeRoot({ actor: OLENA, keyVersion: 1, root, recoveryConfirmed: true })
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
    await writeRoot({ actor: OLENA, keyVersion: 2, root, recoveryConfirmed: false })
    await confirmRecovery(OLENA, 1)
    expect((await readRoot(OLENA))?.recoveryConfirmed).toBe(false)
    await confirmRecovery(OLENA, 2)
    expect((await readRoot(OLENA))?.recoveryConfirmed).toBe(true)
  })

  it('has no root for an account it never kept one for', async () => {
    expect(await readRoot(TARAS)).toBeNull()
  })

  it("removes other accounts' roots, and all of them on a sign-out", async () => {
    await writeRoot({ actor: OLENA, keyVersion: 1, root, recoveryConfirmed: true })
    await writeRoot({ actor: TARAS, keyVersion: 1, root, recoveryConfirmed: true })
    await removeOtherRoots(TARAS)
    expect(await readRoot(OLENA)).toBeNull()
    expect(await readRoot(TARAS)).not.toBeNull()
    await removeAllRoots()
    expect(await readRoot(TARAS)).toBeNull()
  })
})
