import { api } from './api'
import type { Post } from './posts'
import { type ListCopy, useList } from './query/useList'
import type { Page } from './views'

const PAGE_SIZE = 20

export type PostStream = Pick<ListCopy<Post>, 'more'> & {
  status: 'loading' | 'ready' | 'failed'
  error?: unknown
  posts: Post[]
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
  const firstPage = `${path}?limit=${PAGE_SIZE}`
  const { loaded, now, restart, loadMore, edit, merge } = useList<Post>(['posts', path], {
    first: () => api<Page<Post>>(firstPage),
    next: (cursor) => api<Page<Post>>(`${firstPage}&cursor=${cursor}`),
    idOf: (post) => post.id,
  })

  async function refresh(): Promise<Post[]> {
    if (!now()) return []
    let fresh: Post[] = []
    try {
      await merge(api<Page<Post>>(firstPage), (list, page) => {
        const known = new Set(list.items.map((post) => post.id))
        fresh = page.items.filter((post) => !known.has(post.id))
        return { ...list, items: withFreshPage(list.items, page.items) }
      })
    } catch {
      // Offline: the posts shown stay.
    }
    return fresh
  }

  return {
    status: loaded.status,
    ...(loaded.status === 'failed' && { error: loaded.error }),
    posts: loaded.status === 'ready' ? loaded.data.items : [],
    more: loaded.status === 'ready' ? loaded.data.more : 'idle',
    retry: restart,
    loadMore,
    refresh,
    add: (post) => edit((posts) => withNewPost(posts, post, pinnedFirst)),
    remove: (post) => edit((posts) => posts.filter((shown) => shown.id !== post.id)),
    pinChanged: (post) => edit((posts) => withPinChange(posts, post)),
  }
}
