import { ApiError } from '@pletyvo/api-client/api'
import { askInstance, type InstanceInfo } from './instance'

/*
 * The phone app isn't a page of some server: the person says which one is
 * theirs, and the app finds out whether it can work with it.
 */

/**
 * The address of the server that someone typed, as in `https://example.org`:
 * bare, from a link, or at the end of a handle. Null when there is none.
 * Letters beyond a to z come out as `xn--…`, so one that only looks like a
 * Latin letter can't pass for it. `plainHttp` lets `http://` through too.
 */
export function serverAddress(typed: string, plainHttp: boolean): string | null {
  const text = typed.trim().replace(/\.$/, '')
  try {
    const { protocol, hostname, origin } = new URL(text.includes('://') ? text : `https://${text}`)
    const open = protocol === 'https:' && hostname.includes('.')
    return open || (plainHttp && protocol === 'http:') ? origin : null
  } catch {
    return null
  }
}

/** The least `apiLevel` that the app works with. */
const LEVEL = 1

export type ServerCheck =
  | { ok: true; address: string; info: InstanceInfo }
  | { ok: false; why: 'unreachable' | 'notPletyvo' | 'tooOld' }

/** Whether the app can work with the server at `address`; if so, the address to talk to it at. */
export const checkServer = (address: string): Promise<ServerCheck> => check(address, true)

async function check(address: string, mayMove: boolean): Promise<ServerCheck> {
  let info: InstanceInfo
  try {
    info = await askInstance(address)
  } catch (error) {
    // A Pletyvo server says why it refuses. `HTTP_ERROR` is someone else's answer: its proxy's, while it is down, or another site's.
    const its = error instanceof ApiError && (error.code !== 'HTTP_ERROR' || error.status >= 500)
    return { ok: false, why: its ? 'unreachable' : 'notPletyvo' }
  }

  // A server knows its own name, and people see that name in every handle. One that was reached
  // by another (`www.`, a redirect) or that says another's is asked for again under that name.
  const { protocol, host } = new URL(address)
  if (info.host !== host) {
    const own = typeof info.host === 'string' ? serverAddress(`${protocol}//${info.host}`, protocol === 'http:') : null
    return own && mayMove ? check(own, false) : { ok: false, why: 'notPletyvo' }
  }

  return (info.apiLevel ?? 0) >= LEVEL ? { ok: true, address, info } : { ok: false, why: 'tooOld' }
}
