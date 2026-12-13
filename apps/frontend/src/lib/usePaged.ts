import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import type { Page } from './views'

/** `path` with the page size and cursor added to whatever query it has. */
export const pageOf = (path: string, limit: number, cursor?: string) =>
  `${path}${path.includes('?') ? '&' : '?'}limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`

type State<T> = {
  key: string
  /** Which read of the list this is; a new one each time the path changes. */
  generation: number
  status: 'loading' | 'ready' | 'failed'
  error?: unknown
  items: T[]
  cursor: string | null
  /** The next page: none left (`done`), loading, or failed. */
  more: 'idle' | 'loading' | 'failed' | 'done'
  /** The list of an earlier path, shown while this one loads. */
  stale?: boolean
}

export type Paged<T> = Omit<State<T>, 'key' | 'generation' | 'cursor'> & {
  retry: () => void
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
  const [attempt, setAttempt] = useState(0)
  const key = `${path}#${attempt}`
  const [state, setState] = useState<State<T> | null>(null)
  const generations = useRef(0)

  useEffect(() => {
    if (path === null) return
    let live = true
    // A path searched again later is a new read; pages of the old one mustn't land in it.
    const generation = ++generations.current
    api<Page<T>>(pageOf(path, limit)).then(
      (page) => {
        if (live) setState({ key, generation, status: 'ready', items: page.items, cursor: page.nextCursor, more: page.nextCursor ? 'idle' : 'done' })
      },
      (error: unknown) => {
        if (live) setState({ key, generation, status: 'failed', error, items: [], cursor: null, more: 'idle' })
      },
    )
    return () => {
      live = false
    }
  }, [path, key, limit])

  // While another query loads, the last list stays (marked stale), so the page doesn't jump.
  const current: State<T> =
    state?.key === key
      ? state
      : state?.status === 'ready'
        ? { ...state, key, stale: true }
        : { key, generation: -1, status: 'loading', items: [], cursor: null, more: 'idle' }
  const change = (next: (s: State<T>) => State<T>) => setState((s) => (s?.key === key ? next(s) : s))
  const changeRead = (generation: number, next: (s: State<T>) => State<T>) =>
    setState((s) => (s?.generation === generation ? next(s) : s))

  function loadMore() {
    const cursor = current.cursor
    if (current.status !== 'ready' || current.stale || !cursor || current.more === 'loading') return
    const generation = current.generation
    change((s) => ({ ...s, more: 'loading' }))
    api<Page<T>>(pageOf(path!, limit, cursor)).then(
      (page) =>
        changeRead(generation, (s) => {
          const shown = new Set(s.items.map(idOf))
          return {
            ...s,
            items: [...s.items, ...page.items.filter((item) => !shown.has(idOf(item)))],
            cursor: page.nextCursor,
            more: page.nextCursor ? 'idle' : 'done',
          }
        }),
      () => changeRead(generation, (s) => ({ ...s, more: 'failed' })),
    )
  }

  const { key: _key, generation: _generation, cursor: _cursor, ...shown } = current
  return {
    ...shown,
    retry: () => setAttempt((n) => n + 1),
    loadMore,
    stale: current.stale ?? false,
    update: (match, edit) => change((s) => ({ ...s, items: s.items.map((item) => (match(item) ? edit(item) : item)) })),
    remove: (match) => {
      change((s) => ({ ...s, items: s.items.filter((item) => !match(item)) }))
      // Nothing left to show, but more on the server: read the list again.
      if (current.cursor && current.items.every(match)) setAttempt((n) => n + 1)
    },
  }
}
