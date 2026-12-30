import { useEffect, useRef } from 'react'
import { api } from './api'
import type { PostVisibility } from './posts'
import { type Shared, sharedRead } from './query/sharedRead'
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

const pending = sharedRead('pending posts', async () => (await api<{ items: PendingPost[] }>('/pending-posts')).items)
const NONE: PendingPost[] = []
const known = (read: Shared<PendingPost[]>) => (read.status === 'ready' ? read.data : NONE)

/** How many places show them now. */
let places = 0
let reads = 0
let timer: ReturnType<typeof setTimeout> | undefined
/** Only the newest question goes on to the next one, once it is answered. */
let asked = 0

/** Reads the list, and goes on while there is anything in it and somewhere shows it. */
async function read(): Promise<void> {
  clearTimeout(timer)
  const question = ++asked
  // Offline, the ones shown stay, and the next read tries again.
  await pending.ask()
  if (question !== asked) return
  reads += 1
  if (known(pending.now()).length > 0 && places > 0) timer = setTimeout(() => void read(), pollDelay(reads))
}

onSignedOut(() => clearTimeout(timer))

/** A post was just sent to be processed. */
export function pendingPostAdded(post: PendingPost): void {
  reads = 0
  pending.edit((items = []) => [post, ...items.filter((item) => item.id !== post.id)])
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

/** Whether `post` is for one of these walls; without any, every post is. */
const isFor = (post: PendingPost, walls?: readonly string[]) =>
  !walls || walls.some((wall) => wall.toLowerCase() === post.wall.toLowerCase())

/**
 * The user's pending posts for the walls named (all of them without).
 * `onGone` is called when one is no longer there: published, most often, so
 * the posts shown are read again.
 */
export function usePendingPosts(walls: readonly string[] | undefined, onGone: () => void): PendingPost[] {
  const all = known(pending.use())
  useEffect(() => {
    places += 1
    if (places === 1) {
      reads = 0
      void read()
    }
    return () => {
      places -= 1
      if (places === 0) clearTimeout(timer)
    }
  }, [])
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
