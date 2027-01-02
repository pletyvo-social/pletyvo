import { api } from '@pletyvo/api-client/api'
import type { Page } from '@pletyvo/types'
import { useId } from 'react'
import { type Loaded, useRead } from './useRead'

/** A list as far as it was read. */
export type ListCopy<T> = {
  items: T[]
  /** Where the next page starts; null when there is none. */
  cursor: string | null
  /** The next page: none left (`done`), loading, or failed (`moreError` says why). */
  more: 'idle' | 'loading' | 'failed' | 'done'
  moreError?: unknown
  /** Which reading of the list this is: another one each time it starts over. */
  start: number
  /** Taken out here since: a page read before that doesn't bring them back. */
  gone: ReadonlySet<string>
}

export type List<T> = {
  loaded: Loaded<ListCopy<T>>
  /** The list as it is at this moment, for code that runs later than the render; undefined while it isn't loaded. */
  now: () => ListCopy<T> | undefined
  /** Forgets what is shown and reads the first page, from "loading". */
  restart: () => void
  /** Reads what is shown again and puts it in its place. Until then, and if that fails, the list stays. */
  refresh: () => Promise<void>
  /** As `Read.refreshOrThrow()`: `refresh()` for someone who asks for it. */
  refreshOrThrow: () => Promise<void>
  /** Reads the next page, once however often it's called, and adds it, if the list still ends where that page starts. */
  loadMore: () => void
  /** As `Read.saved()`: reads the list again if a read may have missed a change that began at `began`. */
  saved: (began: number) => void
  /** Changes the items, unless the list isn't loaded. */
  edit: (change: (items: T[], list: ListCopy<T>) => T[]) => void
  /**
   * Waits for `page` and puts it into the list as it is by then: whatever was
   * added, changed or taken out meanwhile stays so. Nothing, if the list
   * started over meanwhile. Rejects when `page` does.
   */
  merge: (page: Promise<Page<T>>, into: (list: ListCopy<T>, page: Page<T>) => ListCopy<T>) => Promise<void>
}

type Source<T> = {
  /** Reads the first page; `shown`: how many items there are, when it's read again. */
  first: (shown: number) => Promise<Page<T>>
  next: (cursor: string) => Promise<Page<T>>
  /** Keeps an item that moved between pages from showing twice. */
  idOf: (item: T) => string
}

const NONE: ReadonlySet<string> = new Set()
let starts = 0

/** What a list that ends with this page has after it. */
export const restOf = ({ nextCursor }: Page<unknown>) => ({
  cursor: nextCursor,
  more: nextCursor ? ('idle' as const) : ('done' as const),
  moreError: undefined,
})

/** The list starting over from this page, which is read already. */
export const startedOver = <T>(list: ListCopy<T>, page: Page<T>): ListCopy<T> => ({
  ...list,
  items: page.items,
  ...restOf(page),
  start: ++starts,
})

/**
 * A list read a page at a time. Each place that shows it has pages of its
 * own, so opening the same list elsewhere doesn't fold this one up. With
 * `key` null, nothing is read.
 */
export function useList<T>(key: readonly string[] | null, { first, next, idOf }: Source<T>): List<T> {
  const place = useId()
  const read = useRead<ListCopy<T>>(key && [...key, place], async (shown) => {
    const page = await first(shown?.items.length ?? 0)
    return { items: page.items, ...restOf(page), start: shown?.start ?? ++starts, gone: NONE }
  })

  /** Changes the list, unless it's another reading than `start`. */
  const change = (start: number | undefined, to: (list: ListCopy<T>) => ListCopy<T>) =>
    read.edit((list) => (list.start === start ? to(list) : list))

  const merge: List<T>['merge'] = async (question, into) => {
    const start = read.now()?.start
    const page = await question
    change(start, (list) => into(list, { ...page, items: page.items.filter((item) => !list.gone.has(idOf(item))) }))
  }

  return {
    loaded: read.loaded,
    now: read.now,
    restart: read.restart,
    refresh: read.refresh,
    refreshOrThrow: read.refreshOrThrow,
    saved: read.saved,
    merge,
    loadMore: () => {
      const { cursor, more, start } = read.now() ?? {}
      if (!cursor || more === 'loading') return
      // Read again meanwhile, the list may end elsewhere: this page isn't its next one any more.
      const follows = (list: ListCopy<T>) => list.cursor === cursor
      change(start, (list) => ({ ...list, more: 'loading', moreError: undefined }))
      merge(next(cursor), (list, page) => {
        if (!follows(list)) return list
        const shown = new Set(list.items.map(idOf))
        return { ...list, items: [...list.items, ...page.items.filter((item) => !shown.has(idOf(item)))], ...restOf(page) }
      }).catch((error: unknown) => change(start, (list) => (follows(list) ? { ...list, more: 'failed', moreError: error } : list)))
    },
    edit: (to) =>
      read.edit((list) => {
        const items = to(list.items, list)
        const kept = new Set(items.map(idOf))
        const gone = [...list.gone, ...list.items.map(idOf)].filter((id) => !kept.has(id))
        return { ...list, items, gone: gone.length ? new Set(gone) : NONE }
      }),
  }
}

/** The list the API has at `path`, which has a query: a next page's cursor is added to it. With `path` null, nothing is read. */
export function useListAt<T>(path: string | null, idOf: (item: T) => string): List<T> {
  return useList<T>(path === null ? null : ['list', path], {
    first: () => api<Page<T>>(path!),
    next: (cursor) => api<Page<T>>(`${path}&cursor=${encodeURIComponent(cursor)}`),
    idOf,
  })
}
