/*
 * What the shared code needs of the device it runs on, a browser or a
 * phone. Each app hands in its own as it starts (`setPlatform`), and the
 * shared code uses no `window`, `document` or `navigator` of its own.
 */

/** Small texts by name. Where they can't be kept, they read as empty: nothing here throws. */
export type KeyValue = {
  get: (key: string) => string | null
  set: (key: string, value: string) => void
  remove: (key: string) => void
}

export type UploadRequest = {
  method: 'POST' | 'PUT'
  url: string
  headers: Record<string, string>
  body: FormData | Blob
  /** `total` is undefined when it can't be told. */
  onProgress?: (sent: number, total: number | undefined) => void
  signal?: AbortSignal
}

/** What this device holds of one account's encrypted messages. */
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

/** The roots kept on this device, one for each account (by actor URI), out of reach of anything but this app. */
export type RootStore = {
  /** Null when there is none, or it no longer opens. */
  read: (actor: string) => Promise<DeviceRoot | null>
  write: (root: DeviceRoot) => Promise<void>
  /** Notes whether the recovery key of `keyVersion` was typed back. */
  confirm: (actor: string, keyVersion: number, confirmed: boolean) => Promise<void>
  remove: (actor: string) => Promise<void>
  /** Every account's but `actor`'s: this device is someone else's now. */
  removeOthers: (actor: string) => Promise<void>
  removeAll: () => Promise<void>
}

export type Platform = {
  /**
   * The server the app talks to, as what comes before `/api/v1` in an
   * address: '' in a browser (the server the page came from),
   * `https://example.org` in the phone app.
   */
  server: () => string
  /** Kept on this device. */
  settings: KeyValue & {
    /** Calls `changed` when another tab changed `key`; the answer stops it. */
    onElsewhere: (key: string, changed: () => void) => () => void
  }
  /** Kept until the tab or the app is closed. */
  visit: KeyValue
  /** Runs `work` while no other work of the same name runs, in the app's other tabs either: one at a time, in the order asked. */
  alone: <T>(name: string, work: () => Promise<T>) => Promise<T>
  /** Takes `name` until the function it answers with is called; null while another tab has it. */
  hold: (name: string) => Promise<(() => void) | null>
  /** The app's other tabs: `heard` gets what they say under `name`, and the answer says something to them. */
  tabs: (name: string, heard: (message: unknown) => void) => (message: unknown) => void
  /** Whether the person has the app in front of them. */
  visible: { now: () => boolean; onChange: (changed: () => void) => () => void }
  /**
   * Sends a file and says how much of it went, which fetch can't. Resolves
   * with any answer of the server's; rejects as fetch does, and with an
   * `AbortError` once `signal` stops it.
   */
  upload: (request: UploadRequest) => Promise<Response>
  roots: RootStore
}

let current: Platform | null = null
const waiting: ((platform: Platform) => void)[] = []

/** Hands in the device's platform. Each app calls it once, before it shows anything. */
export function setPlatform(platform: Platform): void {
  current = platform
  for (const start of waiting.splice(0)) start(platform)
}

export function platform(): Platform {
  if (!current) throw new Error('No platform yet: the app calls setPlatform() first')
  return current
}

/** For modules that listen from the start of the app: runs `start` once there is a platform. */
export function whenPlatform(start: (platform: Platform) => void): void {
  if (current) start(current)
  else waiting.push(start)
}

/** `Platform.alone` for an app with no other tabs, or that can't take turns with them. */
export function aloneHere(): Platform['alone'] {
  /** The end of the last work of each name that runs or waits. */
  const ends = new Map<string, Promise<void>>()
  return (name, work) => {
    const run = ends.get(name)?.then(work) ?? work()
    const end: Promise<void> = run.then(ignore, ignore).then(() => {
      if (ends.get(name) === end) ends.delete(name)
    })
    ends.set(name, end)
    return run
  }
}

const ignore = () => undefined
