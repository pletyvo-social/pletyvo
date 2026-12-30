import { useEffect, useRef, useSyncExternalStore } from 'react'
import { api } from './api'
import { useListAt } from './query/useList'
import { moment } from './query/useRead'
import { onSignedOut } from './session'
import type { FriendLookup, Friendship, FriendSummary, FriendView } from './views'

/*
 * Friends: `/api/v1/friends` (apps/backend/src/friends). A person is named
 * by username or handle.
 */

const person = (handle: string) => encodeURIComponent(handle)

/**
 * Asks someone to be friends, with a few words if given; they become friends
 * at once if they had asked first.
 */
export const askFriend = (address: string, message?: string) =>
  api<FriendView>('/friends/requests', { method: 'POST', body: message ? { address, message } : { address } })

export const acceptFriend = (handle: string) =>
  api<FriendView>(`/friends/requests/${person(handle)}/accept`, { method: 'POST' })

/**
 * Takes back the user's request (`outgoing`), or turns down theirs
 * (`incoming`). Only in that direction: if a request came the other way
 * meanwhile, the server answers FRIEND_REQUEST_NOT_FOUND and leaves it alone.
 */
export const dropFriendRequest = (handle: string, direction: 'incoming' | 'outgoing') =>
  api<void>(`/friends/requests/${person(handle)}?direction=${direction}`, { method: 'DELETE' })

export const unfriend = (handle: string) => api<void>(`/friends/${person(handle)}`, { method: 'DELETE' })

/**
 * A person's friends count once the viewer's friendship with them changes:
 * one more on becoming friends, one fewer on ending it. Never below zero:
 * the count and the friendship are read apart, so they can disagree.
 */
export function friendsCountAfter(count: number, before: Friendship | undefined, after: Friendship): number {
  if (before === after) return count
  if (after === 'friends') return count + 1
  return before === 'friends' ? Math.max(0, count - 1) : count
}

/** Who an address belongs to, and where the user stands with them. */
export const lookupFriend = (address: string) =>
  api<FriendLookup>(`/friends/lookup?address=${encodeURIComponent(address)}`)

/** Most messages a request can carry (the backend's limit). */
export const FRIEND_MESSAGE_MAX = 300

/** Longest search the friends list accepts (the backend's limit). */
export const FRIEND_QUERY_MAX = 100

/**
 * The friends or requests at `path`. Requests come in while the app is in the
 * background, so the first page is read again when it comes back; the people
 * shown stay until then, and if that fails.
 */
export function useFriendList(path: string) {
  const list = useListAt<FriendView>(path, (friend) => friend.actor.id)
  // The list on screen by then: another one may have been opened before an answer comes.
  const shown = useRef(list)
  useEffect(() => {
    shown.current = list
  })

  useEffect(() => {
    const onVisible = () => {
      // Still loading: that answer is on its way.
      if (document.visibilityState === 'visible' && shown.current.loaded.status !== 'loading') void shown.current.refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  return {
    loaded: list.loaded,
    retry: list.restart,
    loadMore: list.loadMore,
    /**
     * Runs `step`, which changes on the server where the user stands with
     * `friend`, and shows them so: `gone` from the list, or in their place as
     * `friends`. Rejects when `step` does.
     */
    change: async (friend: FriendView, step: () => Promise<unknown>, after: 'gone' | 'friends') => {
      const began = moment()
      await step()
      const { now, edit, saved, loadMore } = shown.current
      const same = (one: FriendView) => one.actor.id === friend.actor.id
      edit((people) =>
        after === 'gone' ? people.filter((one) => !same(one)) : people.map((one) => (same(one) ? { ...one, friendship: 'friends' } : one)),
      )
      saved(began)
      // None left to show, but more on the server.
      if (now()?.items.length === 0) loadMore()
    },
  }
}

/*
 * The counts of friends and requests, shared by the menus and the friends
 * page: one copy, read again after anything that changes them.
 */
let summary: FriendSummary | null = null
let loading: Promise<void> | null = null
// Something changed while a read was under way: that read may predate it, so read once more.
let stale = false
// Bumped on sign-out, so a read that was under way then is dropped.
let session = 0
const listeners = new Set<() => void>()

// Someone else may sign in next: their counts, not these.
onSignedOut(() => {
  session += 1
  summary = null
  loading = null
  stale = false
  listeners.forEach((listener) => listener())
})

/**
 * Reads the counts again, after a change. A read already under way may have
 * started before the change, so another follows it.
 */
export function refreshFriendSummary(): Promise<void> {
  if (loading) {
    stale = true
    return loading
  }
  return readFriendSummary()
}

/** Reads the counts; a call while one read is under way joins it. */
function readFriendSummary(): Promise<void> {
  const at = session
  loading ??= api<FriendSummary>('/friends/summary')
    .then(
      (next) => {
        if (at !== session) return
        summary = next
        listeners.forEach((listener) => listener())
      },
      // The counts are an extra: the menus go on without them.
      () => {},
    )
    .finally(() => {
      if (at !== session) return
      loading = null
      if (stale) {
        stale = false
        void readFriendSummary()
      }
    })
  return loading
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The counts; null until the first read. Reads them when first used. */
export function useFriendSummary(): FriendSummary | null {
  const value = useSyncExternalStore(subscribe, () => summary)
  useEffect(() => {
    void readFriendSummary()
    // Requests come in while the tab is in the background: count again on return.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void readFriendSummary()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])
  return value
}
