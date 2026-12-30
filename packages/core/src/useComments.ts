import type { Comment } from '@pletyvo/types'
import { useMemo, useState } from 'react'
import { fetchComments, mergeComments } from './comments'
import { useList } from './query/useList'

/** Comments shown when the list opens; older ones come a page at a time. */
const FIRST_PAGE = 3
const PAGE_SIZE = 20

export type CommentList = {
  status: 'loading' | 'ready' | 'failed'
  /** Oldest first, as shown. */
  items: Comment[]
  /** Older ones than these: there are some (`idle`), they load, they couldn't be read, or none are left. */
  earlier: 'idle' | 'loading' | 'failed' | 'done'
  loadEarlier: () => void
  retry: () => void
  /** Shows one just sent, also when the list is still on its way. */
  add: (comment: Comment) => void
  /** Shows a comment as it is now, in its place. */
  update: (comment: Comment) => void
  /** Takes a deleted comment out; an answer to it names it no more. */
  remove: (id: string) => void
}

/** A post's comments: the latest few, and earlier ones on request. */
export function useComments(postId: string): CommentList {
  const { loaded, restart, loadMore, edit } = useList<Comment>(['comments', postId], {
    first: () => fetchComments(postId, FIRST_PAGE),
    next: (cursor) => fetchComments(postId, PAGE_SIZE, cursor),
    idOf: (comment) => comment.id,
  })
  /** Sent here since it opened: an answer to an older question doesn't have them. */
  const [sent, setSent] = useState<Comment[]>([])
  const list = loaded.status === 'ready' ? loaded.data : null
  const items = useMemo(() => mergeComments(sent, list?.items ?? []), [sent, list?.items])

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
    add: (comment) => setSent((comments) => [...comments, comment]),
    update: (comment) => change((comments) => comments.map((c) => (c.id === comment.id ? comment : c))),
    remove: (id) =>
      change((comments) => comments.filter((c) => c.id !== id).map((c) => (c.replyTo?.id === id ? { ...c, replyTo: null } : c))),
  }
}
