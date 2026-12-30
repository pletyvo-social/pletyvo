import type { ActorSummary } from './actors'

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

export type BlockInput = { until: string; reason: string }

/** A rule of `GET /admin/federation/blocks`: a domain and every address under it, or an IP address. */
export type BlockedDomain = {
  /** As stored: lower case, Unicode names as punycode (`xn--p1ai`). */
  domain: string
  /** As people read it (`рф`). */
  unicodeDomain: string
  createdAt: string
}
