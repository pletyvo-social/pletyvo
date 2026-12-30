import type { DeviceRoot, RootStore } from '@pletyvo/core/messages/platform'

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
async function write({ actor, keyVersion, root, recoveryConfirmed }: DeviceRoot): Promise<void> {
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
async function read(actor: string): Promise<DeviceRoot | null> {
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
    await remove(actor)
    return null
  }
}

async function confirm(actor: string, keyVersion: number, confirmed: boolean): Promise<void> {
  await run('readwrite', (store) => {
    const get = store.get(actor)
    get.onsuccess = () => {
      const stored = get.result as Stored | undefined
      if (stored && stored.keyVersion === keyVersion) store.put({ ...stored, recoveryConfirmed: confirmed })
    }
  })
}

async function remove(actor: string): Promise<void> {
  await run('readwrite', (store) => store.delete(actor))
}

async function removeOthers(actor: string): Promise<void> {
  const actors = (await run<IDBValidKey[]>('readonly', (store) => store.getAllKeys())) ?? []
  for (const other of actors) if (other !== actor) await remove(String(other))
}

async function removeAll(): Promise<void> {
  await run('readwrite', (store) => store.clear())
}

export const rootStore: RootStore = { read, write, confirm, remove, removeOthers, removeAll }
