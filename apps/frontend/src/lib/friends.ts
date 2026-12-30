import type { FriendLookup, Friendship, FriendSummary, FriendView } from '@pletyvo/types'
import { useEffect, useRef } from 'react'
import { api } from './api'
import { sharedRead } from './query/sharedRead'
import { useListAt } from './query/useList'
import { moment } from './query/useRead'
import { sessionGeneration } from './session'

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
const summary = sharedRead('friend counts', () => api<FriendSummary>('/friends/summary'))

/**
 * Reads the counts again, after a change. A read already under way may have
 * started before the change, so another follows it: one, which everyone who
 * waited shares.
 */
export async function refreshFriendSummary(): Promise<void> {
  const early = summary.reading()
  const signIn = sessionGeneration()
  await summary.join()
  // Someone else may be signed in by now: their counts, not these.
  if (early && signIn === sessionGeneration()) await summary.join()
}

/** The counts; null until the first read. Reads them when first used. */
export function useFriendSummary(): FriendSummary | null {
  const counts = summary.use()
  useEffect(() => {
    void summary.join()
    // Requests come in while the tab is in the background: count again on return.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void summary.join()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])
  // The counts are an extra: the menus go on without them.
  return counts.status === 'ready' ? counts.data : null
}
