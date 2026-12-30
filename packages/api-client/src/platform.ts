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

/**
 * The phone app's sign-in. A refresh token works once, and answers get lost
 * on the way to a phone. So with the token the app sends an `attempt`, which
 * it wrote down before: as long as it has no answer it sends the same two
 * again, and the server answers the same.
 */
export type KeptSignIn = { refreshToken: string; attempt: string | null }

/** Where an app keeps its sign-in itself. `read` and `write` reject when they can't. */
export type SignInKeeper = {
  /** The app and its version (`ios/1.0.0`), sent as `X-Pletyvo-App`. */
  app: string
  read: () => Promise<KeptSignIn | null>
  /** Resolves once it is kept, or, for null, forgotten. */
  write: (kept: KeptSignIn | null) => Promise<void>
  /** 32 random bytes in base64url. */
  newAttempt: () => string
}

export type Platform = {
  /**
   * The server the app talks to, as what comes before `/api/v1` in an
   * address: '' in a browser (the server the page came from),
   * `https://example.org` in the phone app.
   */
  server: () => string
  /** Null in a browser, where a cookie holds the sign-in. */
  signIn: SignInKeeper | null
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

/** Of each request: cookies go along in a browser, for the refresh token. The phone app sends none. */
export const credentials = (): RequestCredentials => (platform().signIn ? 'omit' : 'same-origin')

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
