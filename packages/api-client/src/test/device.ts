import { aloneHere, type KeyValue, type Platform, setPlatform, type UploadRequest } from '../platform'

/*
 * A device for tests of the shared code, in place of a browser or a phone.
 * What it keeps is in memory; the test says what the app's other tab does,
 * whether the app is in front, and what the server answers to a file.
 * Importing it hands it in; a test that changes it calls `reset()` after.
 */

/** A file on its way, and the server's part in it. */
export type SentFile = UploadRequest & {
  went: (sent: number, total?: number) => void
  answer: (status: number, body?: unknown) => void
  /** The server can't be reached. */
  fail: () => void
}

const kept = (texts: Map<string, string>): KeyValue => ({
  get: (key) => texts.get(key) ?? null,
  set: (key, value) => void texts.set(key, value),
  remove: (key) => void texts.delete(key),
})

export function testDevice() {
  const settings = new Map<string, string>()
  const visit = new Map<string, string>()
  const files: SentFile[] = []
  const said: { name: string; message: unknown }[] = []
  const watching = new Set<{ key: string; changed: () => void }>()
  const listening = new Set<{ name: string; heard: (message: unknown) => void }>()
  const looking = new Set<() => void>()
  let shown = true

  const platform: Platform = {
    server: () => '',
    signIn: null,
    settings: {
      ...kept(settings),
      onElsewhere: (key, changed) => {
        const watcher = { key, changed }
        watching.add(watcher)
        return () => void watching.delete(watcher)
      },
    },
    visit: kept(visit),
    alone: aloneHere(),
    hold: async () => () => undefined,
    // Whoever else listens, as after `vi.resetModules()`, is another tab.
    tabs: (name, heard) => {
      const me = { name, heard }
      listening.add(me)
      return (message) => {
        said.push({ name, message })
        for (const other of listening) if (other !== me && other.name === name) setTimeout(() => other.heard(message))
      }
    },
    visible: {
      now: () => shown,
      onChange: (changed) => {
        looking.add(changed)
        return () => void looking.delete(changed)
      },
    },
    upload: (request) =>
      new Promise((resolve, reject) => {
        const stopped = () => reject(new DOMException('The upload was stopped', 'AbortError'))
        if (request.signal?.aborted) return stopped()
        request.signal?.addEventListener('abort', stopped, { once: true })
        files.push({
          ...request,
          went: (sent, total) => request.onProgress?.(sent, total),
          answer: (status, body) => resolve(new Response(body === undefined ? null : JSON.stringify(body), { status })),
          fail: () => reject(new TypeError('The upload failed')),
        })
      }),
  }

  return {
    platform,
    /** What it keeps, by name. */
    settings,
    /** What it keeps until the app is closed. */
    visit,
    /** The files sent so far, in order. */
    files,
    /** Puts the app in front of the person, or hides it. */
    show(now: boolean) {
      shown = now
      for (const changed of [...looking]) changed()
    },
    /** The app's other tab. */
    otherTab: {
      /** What this one told it. */
      heard: said,
      says(name: string, message: unknown) {
        for (const each of [...listening]) if (each.name === name) each.heard(message)
      },
      /** It keeps `value` under `key`, or forgets it. */
      keeps(key: string, value: string | null) {
        if (value === null) settings.delete(key)
        else settings.set(key, value)
        for (const each of [...watching]) if (each.key === key) each.changed()
      },
    },
    /** As new, except for what has listened to it since the app started. */
    reset() {
      settings.clear()
      visit.clear()
      files.length = 0
      said.length = 0
      shown = true
    },
  }
}

export const device = testDevice()
setPlatform(device.platform)
