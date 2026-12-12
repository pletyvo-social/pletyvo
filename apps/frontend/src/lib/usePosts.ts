import { useEffect, useState } from 'react'
import { api } from './api'
import { pageOf } from './usePaged'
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
  /** A new post, on top. */
  add: (post: Post) => void
  remove: (post: Post) => void
}

/** A wall's or the feed's posts, newest first, a page at a time: `/feed`, `/walls/me/posts`, `/search/posts?q=…`. */
export function usePosts(path: string): PostStream {
  const [attempt, setAttempt] = useState(0)
  const key = `${path}#${attempt}`
  const [state, setState] = useState<State | null>(null)

  useEffect(() => {
    let live = true
    api<Page<Post>>(pageOf(path, PAGE_SIZE)).then(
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
    api<Page<Post>>(pageOf(path, PAGE_SIZE, cursor)).then(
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

  const { key: _key, cursor: _cursor, ...shown } = current
  return {
    ...shown,
    retry: () => setAttempt((n) => n + 1),
    loadMore,
    add: (post) => change((s) => ({ ...s, posts: [post, ...s.posts] })),
    remove: (post) => change((s) => ({ ...s, posts: s.posts.filter((p) => p.id !== post.id) })),
  }
}
