import type { ActorSummary, Friendship } from './views'

/*
 * Search: `/api/v1/search` (apps/backend/src/search). Groups are found by
 * `GET /groups?query=`.
 */

/** `PersonResult`: someone found by name or by address. */
export type PersonResult = {
  actor: ActorSummary
  friendship: Friendship
  /** On this server. */
  local: boolean
  /** The user themselves. */
  self: boolean
}

export type SearchTab = 'all' | 'people' | 'groups' | 'posts'

export const SEARCH_TABS: readonly SearchTab[] = ['all', 'people', 'groups', 'posts']

/**
 * `@name@server`, the leading `@` optional: `{ name, host }`, or null for
 * anything else. A server needs a dot (or is localhost, in development), so
 * a half-typed one isn't looked up.
 */
export function addressOf(text: string): { name: string; host: string } | null {
  const match = /^@?([^@\s/:]+)@((?:[a-z0-9-]+(?:\.[a-z0-9-]+)+|localhost)(?::\d{1,5})?)$/i.exec(text.trim())
  return match ? { name: match[1], host: match[2].toLowerCase() } : null
}

const q = (text: string) => encodeURIComponent(text.trim())

export const searchPaths = {
  people: (text: string) => `/search/people?q=${q(text)}`,
  posts: (text: string) => `/search/posts?q=${q(text)}`,
  groups: (text: string) => `/groups?query=${q(text)}`,
  address: (text: string) => `/search/address?address=${q(text)}`,
}
