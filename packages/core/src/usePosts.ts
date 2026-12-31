import { api } from '@pletyvo/api-client/api'
import type { Page, Post } from '@pletyvo/types'
import { type ListCopy, restOf, startedOver, useListAt } from './query/useList'

const PAGE_SIZE = 20

export type PostStream = Pick<ListCopy<Post>, 'more'> & {
  status: 'loading' | 'ready' | 'failed'
  error?: unknown
  posts: Post[]
  /** Another one each time the posts start over from the newest; undefined until they are there. */
  start?: number
  retry: () => void
  loadMore: () => void
  /** A new post, on top (on a group's wall, below its pinned one). */
  add: (post: Post) => void
  remove: (post: Post) => void
  /** Reads the newest page again and puts what is new in its place; the new ones. None when nothing answers: the posts stay. */
  refresh: () => Promise<Post[]>
  /** As `Read.refreshOrThrow()`, for the newest page. */
  refreshOrThrow: () => Promise<void>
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

/**
 * The list with its first page read again: the page as it is now, then the
 * older posts shown. `asked` are the ids of those shown when it was asked for.
 *
 * The server has the posts newest first, by their ids, but for a wall's pinned
 * one. So a post that isn't in the page though it belongs there is gone,
 * unless it was added here since. And when all of the page is newer than all
 * that was shown, there may be others in between: the list starts over.
 */
export function withFreshPage(
  list: ListCopy<Post>,
  page: Page<Post>,
  asked: ReadonlySet<string>,
  pinnedFirst = false,
): ListCopy<Post> {
  const last = page.items.at(-1)?.id ?? ''
  const fresh = new Set(page.items.map((post) => post.id))
  const rest = list.items.filter((post) => !fresh.has(post.id))
  const older = page.nextCursor ? rest.filter((post) => post.id < last).sort((a, b) => (a.id < b.id ? 1 : -1)) : []
  const added = rest.filter((post) => post.id > last && !asked.has(post.id))
  const under = (posts: Post[]) => added.reduceRight((all, post) => withNewPost(all, post, pinnedFirst), posts)

  if (asked.size > 0 && ![...asked].some((id) => id >= last)) return startedOver(list, { ...page, items: under(page.items) })
  const endsWithPage = older.length === 0 && list.cursor !== page.nextCursor
  return { ...list, items: under([...page.items, ...older]), ...(endsWithPage && restOf(page)) }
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
  const { loaded, now, restart, loadMore, edit, merge } = useListAt<Post>(firstPage, (post) => post.id)

  async function readNewest(): Promise<Post[]> {
    const asked = now()?.items.map((post) => post.id)
    if (!asked) return []
    let fresh: Post[] = []
    await merge(api<Page<Post>>(firstPage), (list, page) => {
      const known = new Set(list.items.map((post) => post.id))
      fresh = page.items.filter((post) => !known.has(post.id))
      return withFreshPage(list, page, new Set(asked), pinnedFirst)
    })
    return fresh
  }

  return {
    status: loaded.status,
    ...(loaded.status === 'failed' && { error: loaded.error }),
    posts: loaded.status === 'ready' ? loaded.data.items : [],
    ...(loaded.status === 'ready' && { start: loaded.data.start }),
    more: loaded.status === 'ready' ? loaded.data.more : 'idle',
    retry: restart,
    loadMore,
    refresh: () => readNewest().catch(() => []),
    refreshOrThrow: async () => {
      if (loaded.status === 'failed') restart()
      else await readNewest()
    },
    add: (post) => edit((posts) => withNewPost(posts, post, pinnedFirst)),
    remove: (post) => edit((posts) => posts.filter((shown) => shown.id !== post.id)),
    pinChanged: (post) => edit((posts) => withPinChange(posts, post)),
  }
}
