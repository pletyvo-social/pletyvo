import { useEffect, useState } from 'react'
import { api } from './api'
import type { Post } from './posts'
import type { Page } from './views'

const PAGE_SIZE = 20

type State = {
  key: string
  status: 'loading' | 'ready' | 'failed'
  error?: unknown
  posts: Post[]
  cursor: string | null
  /** The next, older page: none left (`done`), loading, or failed. */
  more: 'idle' | 'loading' | 'failed' | 'done'
}

export type PostStream = Omit<State, 'key' | 'cursor'> & {
  retry: () => void
  loadMore: () => void
  /** A new post, on top (on a group's wall, below its pinned one). */
  add: (post: Post) => void
  remove: (post: Post) => void
  /** Reads the newest page again and puts what is new in its place; the new ones. */
  refresh: () => Promise<Post[]>
  /** A post was pinned or unpinned; `post` is as it is now. */
  pinChanged: (post: Post) => void
}

/**
 * The posts with a new one on top. On a group's wall (`pinnedFirst`), below
 * the pinned post it leads with, unless the new one is pinned itself;
 * elsewhere (the feed) a group post pinned in its group is a post like any.
 */
export function withNewPost(posts: Post[], post: Post, pinnedFirst = false): Post[] {
  if (!pinnedFirst || post.pinned) return [post, ...posts]
  const pinned = posts.findIndex((shown) => !shown.pinned)
  const at = pinned === -1 ? posts.length : pinned
  return [...posts.slice(0, at), post, ...posts.slice(at)]
}

/** `posts` with the first page read again: as it is now, then the older ones shown. */
export function withFreshPage(posts: Post[], page: Post[]): Post[] {
  const fresh = new Set(page.map((post) => post.id))
  return [...page, ...posts.filter((post) => !fresh.has(post.id))]
}

/**
 * The posts after `post` was pinned or unpinned: it as it is now, and, once
 * pinned, no other post of its wall is (a group has one pin).
 */
export function withPinChange(posts: Post[], post: Post): Post[] {
  return posts.map((shown) =>
    shown.id === post.id
      ? { ...shown, pinned: post.pinned }
      : post.pinned && shown.pinned && shown.wall.id === post.wall.id
        ? { ...shown, pinned: false }
        : shown,
  )
}

/**
 * A wall's or the feed's posts, newest first, a page at a time: `/feed`,
 * `/walls/me/posts`. `pinnedFirst`: a group's wall, which leads with its
 * pinned post.
 */
export function usePosts(path: string, { pinnedFirst = false }: { pinnedFirst?: boolean } = {}): PostStream {
  const [attempt, setAttempt] = useState(0)
  const key = `${path}#${attempt}`
  const [state, setState] = useState<State | null>(null)

  useEffect(() => {
    let live = true
    api<Page<Post>>(`${path}?limit=${PAGE_SIZE}`).then(
      (page) => {
        if (live) setState({ key, status: 'ready', posts: page.items, cursor: page.nextCursor, more: page.nextCursor ? 'idle' : 'done' })
      },
      (error: unknown) => {
        if (live) setState({ key, status: 'failed', error, posts: [], cursor: null, more: 'idle' })
      },
    )
    return () => {
      live = false
    }
  }, [path, key])

  const current: State = state?.key === key ? state : { key, status: 'loading', posts: [], cursor: null, more: 'idle' }
  const change = (next: (s: State) => State) => setState((s) => (s?.key === key ? next(s) : s))

  function loadMore() {
    const cursor = current.cursor
    if (current.status !== 'ready' || !cursor || current.more === 'loading') return
    change((s) => ({ ...s, more: 'loading' }))
    api<Page<Post>>(`${path}?limit=${PAGE_SIZE}&cursor=${cursor}`).then(
      (page) =>
        change((s) => ({
          ...s,
          posts: [...s.posts, ...page.items.filter((p) => !s.posts.some((q) => q.id === p.id))],
          cursor: page.nextCursor,
          more: page.nextCursor ? 'idle' : 'done',
        })),
      () => change((s) => ({ ...s, more: 'failed' })),
    )
  }

  async function refresh(): Promise<Post[]> {
    if (current.status !== 'ready') return []
    try {
      const page = await api<Page<Post>>(`${path}?limit=${PAGE_SIZE}`)
      const known = new Set(current.posts.map((post) => post.id))
      change((s) => ({ ...s, posts: withFreshPage(s.posts, page.items) }))
      return page.items.filter((post) => !known.has(post.id))
    } catch {
      // Offline: the posts shown stay.
      return []
    }
  }

  const { key: _key, cursor: _cursor, ...shown } = current
  return {
    ...shown,
    retry: () => setAttempt((n) => n + 1),
    loadMore,
    refresh,
    add: (post) => change((s) => ({ ...s, posts: withNewPost(s.posts, post, pinnedFirst) })),
    remove: (post) => change((s) => ({ ...s, posts: s.posts.filter((p) => p.id !== post.id) })),
    pinChanged: (post) => change((s) => ({ ...s, posts: withPinChange(s.posts, post) })),
  }
}
