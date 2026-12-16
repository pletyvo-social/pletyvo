/*
 * The root secret of a person's encrypted messages, kept on this device:
 * in IndexedDB, sealed with AES-GCM under a key of this browser's that can't
 * be exported (WebCrypto keeps its bytes out of reach of scripts, this
 * app's included). Nothing here ever goes to the server.
 *
 * One record per account (by actor URI). A sign-out, here or in another
 * tab, removes them all.
 */

const DB_NAME = 'pletyvo-e2ee'
const STORE = 'roots'

/** What this device holds for one account. */
export type DeviceRoot = {
  actor: string
  keyVersion: number
  root: Uint8Array
  /**
   * The person typed part of the recovery key back. Until then the key may
   * be lost: the app makes a new one and shows it again.
   */
  recoveryConfirmed: boolean
}

type Stored = {
  actor: string
  keyVersion: number
  recoveryConfirmed: boolean
  /** AES-GCM, not extractable: structured clone keeps it that way. */
  wrapKey: CryptoKey
  iv: Uint8Array
  sealed: ArrayBuffer
}

const encoder = new TextEncoder()

/** Binds the sealed root to its account and key version: it opens as nothing else. */
function boundTo(actor: string, keyVersion: number): Uint8Array {
  return encoder.encode(`pletyvo/e2ee/device-root/v1\n${actor}\n${keyVersion}`)
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'actor' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB did not open'))
  })
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open()
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const request = work(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(request ? request.result : undefined)
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
    })
  } finally {
    db.close()
  }
}

/** Keeps `root` for `actor`, sealed under a new key of this browser's. */
export async function writeRoot({ actor, keyVersion, root, recoveryConfirmed }: DeviceRoot): Promise<void> {
  const wrapKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: boundTo(actor, keyVersion) as BufferSource },
    wrapKey,
    root as BufferSource,
  )
  const record: Stored = { actor, keyVersion, recoveryConfirmed, wrapKey, iv, sealed }
  await run('readwrite', (store) => store.put(record))
}

/**
 * The root this device keeps for `actor`, or null. One that no longer
 * opens (the browser's key is gone) is removed and counts as none.
 */
export async function readRoot(actor: string): Promise<DeviceRoot | null> {
  const stored = (await run<Stored | undefined>('readonly', (store) => store.get(actor))) ?? undefined
  if (!stored) return null
  try {
    const root = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: stored.iv as BufferSource, additionalData: boundTo(stored.actor, stored.keyVersion) as BufferSource },
      stored.wrapKey,
      stored.sealed,
    )
    return { actor, keyVersion: stored.keyVersion, root: new Uint8Array(root), recoveryConfirmed: stored.recoveryConfirmed }
  } catch {
    await removeRoot(actor)
    return null
  }
}

/** Notes that the person typed the recovery key of `keyVersion` back. */
export async function confirmRecovery(actor: string, keyVersion: number, confirmed = true): Promise<void> {
  const db = await open()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      const store = tx.objectStore(STORE)
      const get = store.get(actor)
      get.onsuccess = () => {
        const stored = get.result as Stored | undefined
        if (stored && stored.keyVersion === keyVersion) store.put({ ...stored, recoveryConfirmed: confirmed })
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
    })
  } finally {
    db.close()
  }
}

export async function removeRoot(actor: string): Promise<void> {
  await run('readwrite', (store) => store.delete(actor))
}

/** Every account's root but `actor`'s: this device is someone else's now. */
export async function removeOtherRoots(actor: string): Promise<void> {
  const actors = (await run<IDBValidKey[]>('readonly', (store) => store.getAllKeys())) ?? []
  for (const other of actors) if (other !== actor) await removeRoot(String(other))
}

/** Every root on this device: a sign-out. */
export async function removeAllRoots(): Promise<void> {
  await run('readwrite', (store) => store.clear())
}
