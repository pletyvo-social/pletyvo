import { rootStore } from './lib/e2ee/rootStore'
import { aloneHere, type KeyValue, type Platform, setPlatform, type UploadRequest } from './lib/platform'

/*
 * The browser, as the shared code uses it (lib/platform.ts). The first
 * import of main.tsx.
 */

/** `storage` is asked for each time: reading `localStorage` throws where cookies are off. */
const kept = (storage: () => Storage): KeyValue => ({
  get: (key) => {
    try {
      return storage().getItem(key)
    } catch {
      return null
    }
  },
  set: (key, value) => {
    try {
      storage().setItem(key, value)
    } catch {
      // Off (a private window), or full: not kept, then.
    }
  },
  remove: (key) => {
    try {
      storage().removeItem(key)
    } catch {
      // Off: nothing was kept.
    }
  },
})

/** Calls `heard` for events of `target` until the function it answers with is called. */
function listen<E extends Event>(target: EventTarget, name: string, heard: (event: E) => void): () => void {
  target.addEventListener(name, heard as EventListener)
  return () => target.removeEventListener(name, heard as EventListener)
}

/** Without Web Locks (a page without https, tests): one at a time in this tab. */
const aloneInThisTab = aloneHere()

const upload = ({ method, url, headers, body, onProgress, signal }: UploadRequest) =>
  new Promise<Response>((resolve, reject) => {
    const stopped = () => reject(new DOMException('The upload was stopped', 'AbortError'))
    if (signal?.aborted) return stopped()
    const xhr = new XMLHttpRequest()
    xhr.open(method, url)
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value)
    xhr.upload.onprogress = (e) => onProgress?.(e.loaded, e.lengthComputable ? e.total : undefined)
    // A 204 with a body, even an empty one, is no Response.
    xhr.onload = () => resolve(new Response(xhr.status === 204 ? null : xhr.responseText, { status: xhr.status }))
    xhr.onerror = () => reject(new TypeError('The upload failed'))
    xhr.onabort = stopped
    signal?.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(body)
  })

const browser: Platform = {
  server: () => '',
  settings: {
    ...kept(() => localStorage),
    onElsewhere: (key, changed) => listen<StorageEvent>(window, 'storage', (event) => event.key === key && changed()),
  },
  visit: kept(() => sessionStorage),
  alone: (name, work) => (navigator.locks ? navigator.locks.request(name, work) : aloneInThisTab(name, work)),
  hold: (name) =>
    new Promise((resolve) => {
      if (!navigator.locks) return resolve(() => undefined)
      void navigator.locks.request(name, { ifAvailable: true }, (lock) => {
        if (lock) return new Promise<void>((letGo) => resolve(letGo))
        resolve(null)
      })
    }),
  tabs: (name, heard) => {
    if (typeof BroadcastChannel === 'undefined') return () => undefined
    const channel = new BroadcastChannel(name)
    listen<MessageEvent<unknown>>(channel, 'message', (event) => heard(event.data))
    return (message) => channel.postMessage(message)
  },
  visible: {
    now: () => document.visibilityState === 'visible',
    onChange: (changed) => listen(document, 'visibilitychange', () => changed()),
  },
  upload,
  roots: rootStore,
}

setPlatform(browser)
