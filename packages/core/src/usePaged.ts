import { useState } from 'react'
import { type ListCopy, useListAt } from './query/useList'

/** `path` with the page size and cursor added to whatever query it has. */
export const pageOf = (path: string, limit: number, cursor?: string) =>
  `${path}${path.includes('?') ? '&' : '?'}limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`

export type Paged<T> = Pick<ListCopy<T>, 'items' | 'more' | 'moreError'> & {
  status: 'loading' | 'ready' | 'failed'
  error?: unknown
  /** Another one each time the list starts over, or is that of another path; undefined until there is one. */
  start?: number
  /** The list of an earlier path, shown while this one loads. */
  stale: boolean
  retry: () => void
  /** Reads it again from its first page, for someone who asks for that: it rejects when nothing answers. Until then the list stays. */
  refreshOrThrow: () => Promise<void>
  loadMore: () => void
  /** Changes one loaded item in place (a friend request sent from the list). */
  update: (match: (item: T) => boolean, change: (item: T) => T) => void
  /**
   * Takes loaded items out (a post deleted from the list), keeping the pages
   * loaded; when none are left but the server has more, reads the list again.
   */
  remove: (match: (item: T) => boolean) => void
}

/**
 * A list read a page at a time from `path` (which may have a query), with
 * `limit` items per page; `idOf` keeps an item that moved between pages from
 * showing twice. With `path` null, nothing is read.
 */
export function usePaged<T>(path: string | null, limit: number, idOf: (item: T) => string): Paged<T> {
  const { loaded, now, restart, refreshOrThrow, loadMore, edit } = useListAt<T>(path === null ? null : pageOf(path, limit), idOf)

  // While another query loads, the last list stays (marked stale), so the page doesn't jump.
  const [last, setLast] = useState<ListCopy<T> | null>(null)
  const list = loaded.status === 'ready' ? loaded.data : loaded.status === 'loading' ? last : null
  if (list !== last) setLast(list)

  function startOver() {
    // As it is at this moment: what was just taken out doesn't show while the list loads.
    const shown = now()
    if (shown) setLast(shown)
    restart()
  }

  return {
    status: list ? 'ready' : loaded.status,
    ...(loaded.status === 'failed' && { error: loaded.error }),
    items: list?.items ?? [],
    start: list?.start,
    more: list?.more ?? 'idle',
    moreError: list?.moreError,
    stale: list !== null && loaded.status !== 'ready',
    retry: startOver,
    refreshOrThrow,
    loadMore,
    update: (match, change) => edit((items) => items.map((item) => (match(item) ? change(item) : item))),
    remove: (match) => {
      edit((items) => items.filter((item) => !match(item)))
      const left = now()
      // Nothing left to show, but more on the server: read the list again.
      if (left?.items.length === 0 && left.cursor) startOver()
    },
  }
}
