import type { KeyValue, Platform } from '@pletyvo/api-client/platform'
import { Storage } from 'expo-sqlite/kv-store'

/*
 * What the app keeps on the phone in the clear: its server, the language,
 * and what the shared code notes down. Never a key, a token or a word of a
 * private message: those are in secrets.ts, or nowhere.
 */

const kept = (under: string): KeyValue => ({
  get: (key) => {
    try {
      return Storage.getItemSync(under + key)
    } catch {
      return null
    }
  },
  set: (key, value) => {
    try {
      Storage.setItemSync(under + key, value)
    } catch {
      // The phone is full: not kept, then.
    }
  },
  remove: (key) => {
    try {
      Storage.removeItemSync(under + key)
    } catch {
      // As above.
    }
  },
})

export const settings: Platform['settings'] = { ...kept(''), onElsewhere: () => () => undefined }

/**
 * A browser keeps this until its tab is closed. The system closes an app in
 * the background whenever it needs the room, so here it stays through a
 * restart: whoever went to read the code in their mail comes back to the
 * step that asks for it.
 */
export const visit = kept('visit:')

const SERVER = 'server'

let chosen = settings.get(SERVER) ?? 'https://pletyvo.net.ua'

/** The server the app talks to, as in `https://example.org`. */
export const currentServer = (): string => chosen

/** Turns to another server: for someone who isn't signed in. */
export function chooseServer(address: string): void {
  chosen = address
  settings.set(SERVER, address)
}
