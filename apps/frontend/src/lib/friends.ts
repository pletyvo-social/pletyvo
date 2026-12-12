import { api } from './api'
import type { FriendView } from './views'

/*
 * Friends: `/api/v1/friends` (apps/backend/src/friends). A person is named
 * by username or handle.
 */

const person = (handle: string) => encodeURIComponent(handle)

/** Asks someone to be friends; they become friends at once if they had asked first. */
export const askFriend = (address: string) =>
  api<FriendView>('/friends/requests', { method: 'POST', body: { address } })

export const acceptFriend = (handle: string) =>
  api<FriendView>(`/friends/requests/${person(handle)}/accept`, { method: 'POST' })

/**
 * Takes back the user's request (`outgoing`), or turns down theirs
 * (`incoming`). Only the one the user saw: if it changed meanwhile, the
 * server answers FRIEND_REQUEST_NOT_FOUND and leaves the other alone.
 */
export const dropFriendRequest = (handle: string, direction: 'incoming' | 'outgoing') =>
  api<void>(`/friends/requests/${person(handle)}?direction=${direction}`, { method: 'DELETE' })

export const unfriend = (handle: string) => api<void>(`/friends/${person(handle)}`, { method: 'DELETE' })
