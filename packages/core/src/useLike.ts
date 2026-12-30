import type { Likes } from '@pletyvo/types'
import { useEffect, useState } from 'react'
import { createLikeSync, type LikeSync } from './likeSync'
import { setLiked } from './posts'

type Listener = (view: Likes, failed: boolean) => void

/** One post's or comment's sync, with the cards showing it right now. */
type Entry = { sync: LikeSync; failed: boolean; listeners: Set<Listener> }

/*
 * One sync per post or comment, shared by every card showing it and kept
 * while a request is on its way. A card that is hidden and shown again
 * (the feed filters) picks up the same queue, so an old request can't
 * overwrite what the viewer did since. Dropped once idle and unwatched.
 */
const entries = new Map<string, Entry>()

function entryOf(id: string, initial: Likes): Entry {
  const known = entries.get(id)
  if (known) return known
  const entry: Entry = { sync: null as unknown as LikeSync, failed: false, listeners: new Set() }
  entry.sync = createLikeSync({
    initial,
    send: (liked) => setLiked(id, liked),
    onChange: (view) => entry.listeners.forEach((listener) => listener(view, entry.failed)),
    onError: () => {
      entry.failed = true
      entry.listeners.forEach((listener) => listener(entry.sync.view, true))
    },
    onSettled: () => release(id, entry),
  })
  entries.set(id, entry)
  return entry
}

function release(id: string, entry: Entry) {
  if (entry.listeners.size === 0 && !entry.sync.busy && entries.get(id) === entry) entries.delete(id)
}

/**
 * The like button's state for a post or a comment: shows a click at once,
 * sends it in the background and goes back if the server says no.
 * `failed` stays set until the next click.
 */
export function useLike(id: string, initial: Likes) {
  // What a request still on its way has shown wins over the fetched value.
  const start = (): Likes => entries.get(id)?.sync.view ?? initial
  const [view, setView] = useState(start)
  const [failed, setFailed] = useState(false)
  const [seen, setSeen] = useState(id)

  // Another post or comment starts over (React redoes this render at once).
  if (seen !== id) {
    setSeen(id)
    setView(start())
    setFailed(entries.get(id)?.failed ?? false)
  }

  useEffect(() => {
    const entry = entryOf(id, initial)
    // What an old post's requests still report is dropped (it is unwatched
    // below); a refetched one keeps what the viewer did.
    const listener: Listener = (next, bad) => {
      setView(next)
      setFailed(bad)
    }
    entry.listeners.add(listener)
    listener(entry.sync.view, entry.failed)
    return () => {
      entry.listeners.delete(listener)
      release(id, entry)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  return {
    ...view,
    failed,
    toggle() {
      const entry = entryOf(id, initial)
      entry.failed = false
      setFailed(false)
      entry.sync.want(!view.liked)
    },
  }
}
