import { api } from './api'
import type { ActorSummary } from './views'

/** Who the Moderation page lists. */
export type ModerationFilter = 'all' | 'blocked' | 'banned' | 'verified' | 'admins'

/** `ModeratedUser`: a person of this server as administrators see them. Never their email. */
export type ModeratedUser = {
  actor: ActorSummary
  role: 'user' | 'admin'
  verified: boolean
  /** When their block ends; null unless one is in force. */
  blockedUntil: string | null
  blockReason: string | null
  banned: boolean
  createdAt: string
}

export type ModeratedUserPage = { items: ModeratedUser[]; nextCursor: string | null }

/** What the person reads at sign-in: at most this many characters (the server's limit). */
export const BLOCK_REASON_MAX = 500
/** A block lasts at most this long; longer is a ban. */
export const BLOCK_MAX_DAYS = 365

export type BlockInput = { until: string; reason: string }

const person = (username: string) => `/admin/users/${encodeURIComponent(username)}`

/** `GET /admin/users`: newest first. */
export function listModeratedUsers({ filter, q, cursor }: { filter: ModerationFilter; q?: string; cursor?: string }) {
  const query = new URLSearchParams({ filter })
  if (q) query.set('q', q)
  if (cursor) query.set('cursor', cursor)
  return api<ModeratedUserPage>(`/admin/users?${query.toString()}`)
}

export const blockUser = (username: string, input: BlockInput) =>
  api<ModeratedUser>(`${person(username)}/block`, { method: 'PUT', body: input })
export const unblockUser = (username: string) => api<ModeratedUser>(`${person(username)}/block`, { method: 'DELETE' })
export const banUser = (username: string) => api<ModeratedUser>(`${person(username)}/ban`, { method: 'PUT' })
export const unbanUser = (username: string) => api<ModeratedUser>(`${person(username)}/ban`, { method: 'DELETE' })
export const verifyUser = (username: string) => api<ModeratedUser>(`${person(username)}/verified`, { method: 'PUT' })
export const unverifyUser = (username: string) => api<ModeratedUser>(`${person(username)}/verified`, { method: 'DELETE' })
