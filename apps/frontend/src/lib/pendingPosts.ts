import { useEffect, useRef, useSyncExternalStore } from 'react'
import { api } from './api'
import type { PostVisibility } from './posts'
import { onSignedOut } from './session'
import type { ActorSummary } from './views'

/*
 * The user's posts whose photos and videos the server still processes
 * (`/api/v1/pending-posts`): theirs alone to see. One gone from the list was
 * published, taken back, or failed (a `post_failed` notification says so).
 */

/** `PendingPost`, as the backend serves it. */
export type PendingPost = {
  id: string
  /** The name of the wall it is for: a username, a group's slug, or `@slug@server`. */
  wall: string
  author: ActorSummary
  text: string | null
  visibility: PostVisibility
  photos: number
  videos: number
  createdAt: string
}

/** How long until the list is read again: soon at first (photos take seconds), then less often. */
export function pollDelay(reads: number): number {
  return reads < 10 ? 1500 : 5000
}

let items: PendingPost[] = []
let reads = 0
let timer: ReturnType<typeof setTimeout> | undefined
/** An answer to an older question, or for the last account, is dropped. */
let asked = 0
const listeners = new Set<() => void>()

function show(next: PendingPost[]) {
  if (next.length === 0 && items.length === 0) return
  items = next
  for (const listener of listeners) listener()
}

/** Reads the list, and goes on while there is anything in it and somewhere shows it. */
async function read(): Promise<void> {
  clearTimeout(timer)
  const question = ++asked
  try {
    const page = await api<{ items: PendingPost[] }>('/pending-posts')
    if (question !== asked) return
    show(page.items)
  } catch {
    // Offline: the ones shown stay, and the next read tries again.
    if (question !== asked) return
  }
  reads += 1
  if (items.length > 0 && listeners.size > 0) timer = setTimeout(() => void read(), pollDelay(reads))
}

onSignedOut(() => {
  clearTimeout(timer)
  asked += 1
  show([])
})

/** A post was just sent to be processed. */
export function pendingPostAdded(post: PendingPost): void {
  reads = 0
  show([post, ...items.filter((item) => item.id !== post.id)])
  void read()
}

/** Takes a post back; one published or failed meanwhile just goes from the list. */
export async function cancelPendingPost(id: string): Promise<void> {
  await api<void>(`/pending-posts/${id}`, { method: 'DELETE' })
  await read()
}

/** Reads the list again now, as after a cancel that came too late. */
export function refreshPendingPosts(): Promise<void> {
  return read()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    reads = 0
    void read()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) clearTimeout(timer)
  }
}

/** Whether `post` is for one of these walls; without any, every post is. */
const isFor = (post: PendingPost, walls?: readonly string[]) =>
  !walls || walls.some((wall) => wall.toLowerCase() === post.wall.toLowerCase())

/**
 * The user's pending posts for the walls named (all of them without).
 * `onGone` is called when one is no longer there: published, most often, so
 * the posts shown are read again.
 */
export function usePendingPosts(walls: readonly string[] | undefined, onGone: () => void): PendingPost[] {
  const all = useSyncExternalStore(subscribe, () => items)
  const mine = all.filter((post) => isFor(post, walls))
  const ids = mine.map((post) => post.id).join(' ')
  const before = useRef(ids)
  const gone = useRef(onGone)
  useEffect(() => {
    gone.current = onGone
  })
  useEffect(() => {
    const now = new Set(ids.split(' '))
    const left = before.current.split(' ').some((id) => id && !now.has(id))
    before.current = ids
    if (left) gone.current()
  }, [ids])
  return mine
}
