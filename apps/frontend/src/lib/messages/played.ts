import { useCallback, useSyncExternalStore } from 'react'
import { onSignedOut, sessionAccount } from '../session'

/*
 * Which round videos the person has played with sound: the others have a
 * dot. Kept on this device only, as ids of messages, and gone on sign-out:
 * neither the server nor who sent it is told. Ids of messages go by time.
 */

const KEY = 'pletyvo.playedRounds'
/** As many ids are kept; older messages than those count as played. */
const LIMIT = 500
/** On a new device, what came longer ago than this counts as played: it may have been, on another one. */
const FRESH_MS = 24 * 60 * 60 * 1000

/** `since`: the messages up to this id count as played. */
type Played = { account: string | null; since: string; ids: string[] }

let known: Played | null = null
const listeners = new Set<() => void>()

/** What the id of a message sent at `time` starts with (UUIDv7). */
function idAt(time: number): string {
  const hex = Math.max(0, time).toString(16).padStart(12, '0')
  return `${hex.slice(0, 8)}-${hex.slice(8)}`
}

function stored(): Played | null {
  try {
    const { account, since, ids } = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Played
    if (account !== sessionAccount() || typeof since !== 'string' || !Array.isArray(ids)) return null
    return { account, since, ids: ids.filter((id) => typeof id === 'string') }
  } catch {
    return null
  }
}

function keep(next: Played) {
  known = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* Storage may be disabled: known until the app is closed. */
  }
}

function played(): Played {
  if (known?.account !== sessionAccount()) {
    known = stored()
    if (!known) keep({ account: sessionAccount(), since: idAt(Date.now() - FRESH_MS), ids: [] })
  }
  return known!
}

function changed() {
  for (const listener of listeners) listener()
}

onSignedOut(() => {
  known = null
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* Storage may be disabled. */
  }
  changed()
})

// Played in another tab.
if (typeof window !== 'undefined')
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY) return
    known = null
    changed()
  })

/** The round video of message `id` was played with sound. */
export function markPlayed(id: string): void {
  const { account, since: ours, ids } = played()
  // Another tab may have added to what is stored, and storage may have refused what this one knows.
  const theirs = stored()
  const since = theirs && theirs.since > ours ? theirs.since : ours
  const all = new Set([...ids, ...(theirs?.ids ?? [])])
  if (id <= since || all.has(id)) return
  const next = [...all.add(id)].filter((one) => one > since).sort()
  const dropped = next.splice(0, Math.max(0, next.length - LIMIT))
  keep({ account, since: dropped.at(-1) ?? since, ids: next })
  changed()
}

export function isPlayed(id: string): boolean {
  const { since, ids } = played()
  return id <= since || ids.includes(id)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function usePlayed(id: string): boolean {
  const now = useCallback(() => isPlayed(id), [id])
  return useSyncExternalStore(subscribe, now, now)
}
