import { api } from './api'
import type { ActorSummary } from './views'

/** One emoji people reacted with, how many, and whether one of them is the viewer. */
export type ReactionCount = { emoji: string; count: number; mine: boolean }

/** `partial`: the comment's server, which counts them, didn't answer, so `items` lacks other servers' people. */
export type Reactions = { items: ReactionCount[]; partial?: boolean }

/** Who reacted to a comment and with what, a page, the newest first. */
export type ReactorPage = { items: { actor: ActorSummary; emoji: string }[]; nextCursor: string | null }

/**
 * The reactions once the viewer's is `emoji` (null: taken back): one more
 * for it, one fewer for the one it replaces, and an emoji nobody gives any
 * more gone. The order stays as it was, a new emoji last.
 */
export function applyReaction(items: ReactionCount[], emoji: string | null): ReactionCount[] {
  const next = items
    .map((item) => (item.mine ? { ...item, count: item.count - 1, mine: false } : item))
    .map((item) => (item.emoji === emoji ? { ...item, count: item.count + 1, mine: true } : item))
  if (emoji && !next.some((item) => item.emoji === emoji)) next.push({ emoji, count: 1, mine: true })
  return next.filter((item) => item.count > 0)
}

/** Reactions as each person gave them (a message's), counted by emoji in the order first given. */
export function countReactions(given: { emoji: string; mine: boolean }[]): ReactionCount[] {
  const counts = new Map<string, ReactionCount>()
  for (const { emoji, mine } of given) {
    const known = counts.get(emoji) ?? { emoji, count: 0, mine: false }
    counts.set(emoji, { emoji, count: known.count + 1, mine: known.mine || mine })
  }
  return [...counts.values()]
}

/** Reacts to a comment, or takes the reaction back (`null`): its reactions now. */
export function setReaction(commentId: string, emoji: string | null): Promise<Reactions> {
  return emoji
    ? api<Reactions>(`/posts/${commentId}/reaction`, { method: 'PUT', body: { emoji } })
    : api<Reactions>(`/posts/${commentId}/reaction`, { method: 'DELETE' })
}

/** The newest who reacted, as many as one page holds (50). */
export function fetchReactors(commentId: string, cursor?: string, limit = 50): Promise<ReactorPage> {
  const after = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
  return api<ReactorPage>(`/posts/${commentId}/reactions?limit=${limit}${after}`)
}
