import type { Comment, Page } from '@pletyvo/types'
import { useMemo, useState } from 'react'
import { fetchComments, mergeComments } from './comments'
import { type ListCopy, restOf, useList } from './query/useList'

/** Comments shown when the list opens; older ones come a page at a time. */
const FIRST_PAGE = 3
const PAGE_SIZE = 20
/** The server gives no more at a time. */
const MOST = 50

export type CommentList = {
  status: 'loading' | 'ready' | 'failed'
  /** Oldest first, as shown. */
  items: Comment[]
  /** Older ones than these: there are some (`idle`), they load, they couldn't be read, or none are left. */
  earlier: 'idle' | 'loading' | 'failed' | 'done'
  loadEarlier: () => void
  retry: () => void
  /** Reads them again, with those that came since, for someone who asks for it: as `Read.refreshOrThrow()`. */
  refreshOrThrow: () => Promise<void>
  /** Shows one just sent, also when the list is still on its way. */
  add: (comment: Comment) => void
  /** Shows a comment as it is now, in its place. */
  update: (comment: Comment) => void
  /** Takes a deleted comment out; an answer to it names it no more. */
  remove: (id: string) => void
}

/** The latest few of a page, as when the list opens: the others wait to be asked for. */
function latestFew({ items, nextCursor }: Page<Comment>) {
  const few = items.slice(0, FIRST_PAGE)
  return { items: few, ...restOf({ items: few, nextCursor: items.length > few.length ? few.at(-1)!.id : nextCursor }) }
}

/**
 * The list with its newest comments read again: those that came since beside
 * those `shown` (oldest first) when they were asked for. Older ones stay as
 * they were, or wait to be asked for. When the page has none of those shown,
 * either they are gone or more came than a page holds: the list then shows
 * the latest few again.
 */
function withFreshComments(list: ListCopy<Comment>, page: Page<Comment>, shown: Comment[]): ListCopy<Comment> {
  const before = new Set(shown.map(({ id }) => id))
  if (!page.items.some(({ id }) => before.has(id))) return { ...list, ...latestFew(page) }

  const last = page.items.at(-1)!.id
  const older = page.nextCursor ? list.items.filter(({ id }) => id < last) : []
  if (older.length > 0) return { ...list, items: [...page.items, ...older] }

  const items = page.items.filter(({ id }) => id >= shown[0].id)
  const nextCursor = items.length < page.items.length ? items.at(-1)!.id : page.nextCursor
  // The next page may be on its way: it still follows these.
  return { ...list, items, ...(nextCursor !== list.cursor && restOf({ items, nextCursor })) }
}

/** A post's comments: the latest few, and earlier ones on request. */
export function useComments(postId: string): CommentList {
  /** Sent here since it opened: an answer to an older question doesn't have them. */
  const [sent, setSent] = useState<Comment[]>([])
  const { loaded, restart, loadMore, edit, merge } = useList<Comment>(['comments', postId], {
    first: () => fetchComments(postId, FIRST_PAGE),
    next: (cursor) => fetchComments(postId, PAGE_SIZE, cursor),
    idOf: (comment) => comment.id,
  })
  const list = loaded.status === 'ready' ? loaded.data : null
  // The list's word is the newer one.
  const items = useMemo(() => mergeComments(list?.items ?? [], sent), [sent, list?.items])

  const change = (to: (comments: Comment[]) => Comment[]) => {
    edit(to)
    setSent(to)
  }
  return {
    status: loaded.status,
    items,
    earlier: list?.more ?? 'idle',
    loadEarlier: loadMore,
    retry: restart,
    refreshOrThrow: async () => {
      if (loaded.status === 'failed') restart()
      if (loaded.status !== 'ready') return
      const page = fetchComments(postId, Math.min(MOST, items.length + PAGE_SIZE))
      await merge(page, (list, fresh) => withFreshComments(list, fresh, items))
      // The answer has them, or they are gone.
      setSent((now) => now.filter((comment) => !sent.includes(comment)))
    },
    add: (comment) => setSent((comments) => [...comments, comment]),
    update: (comment) => change((comments) => comments.map((c) => (c.id === comment.id ? comment : c))),
    remove: (id) =>
      change((comments) => comments.filter((c) => c.id !== id).map((c) => (c.replyTo?.id === id ? { ...c, replyTo: null } : c))),
  }
}
