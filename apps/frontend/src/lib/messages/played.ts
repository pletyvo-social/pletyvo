import { createStore, useStore } from 'zustand'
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

/** Null until something asks (`playedNow`). */
const store = createStore<{ played: Played | null }>()(() => ({ played: null }))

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

function keep(played: Played) {
  store.setState({ played })
  try {
    localStorage.setItem(KEY, JSON.stringify(played))
  } catch {
    /* Storage may be disabled: known until the app is closed. */
  }
}

/** Of the account signed in: read from storage the first time. */
function playedNow(): Played {
  const { played } = store.getState()
  if (played?.account === sessionAccount()) return played
  const first = stored() ?? { account: sessionAccount(), since: idAt(Date.now() - FRESH_MS), ids: [] }
  keep(first)
  return first
}

onSignedOut(() => {
  store.setState({ played: null })
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* Storage may be disabled. */
  }
})

// Played in another tab.
if (typeof window !== 'undefined')
  window.addEventListener('storage', (event) => {
    if (event.key === KEY) store.setState({ played: stored() })
  })

/** The round video of message `id` was played with sound. */
export function markPlayed(id: string): void {
  const { account, since: ours, ids } = playedNow()
  // Another tab may have added to what is stored, and storage may have refused what this one knows.
  const theirs = stored()
  const since = theirs && theirs.since > ours ? theirs.since : ours
  const all = new Set([...ids, ...(theirs?.ids ?? [])])
  if (id <= since || all.has(id)) return
  const next = [...all.add(id)].filter((one) => one > since).sort()
  const dropped = next.splice(0, Math.max(0, next.length - LIMIT))
  keep({ account, since: dropped.at(-1) ?? since, ids: next })
}

export function isPlayed(id: string): boolean {
  const { since, ids } = playedNow()
  return id <= since || ids.includes(id)
}

export function usePlayed(id: string): boolean {
  return useStore(store, () => isPlayed(id))
}
