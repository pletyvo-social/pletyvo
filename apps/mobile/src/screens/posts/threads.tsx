import { ApiError } from '@pletyvo/api-client/api'
import { type CommentList, useComments } from '@pletyvo/core/useComments'
import type { Post } from '@pletyvo/types'
import { createContext, memo, type ReactNode, use, useEffect, useLayoutEffect, useState } from 'react'
import { createStore, type StoreApi, useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'

/*
 * The comments under the posts of a page. A long list draws only the rows near
 * the screen, so which posts have their comments open, and what was read of
 * them, is kept beside the list, for as long as the page is there.
 */

type Thread = {
  open: boolean
  /** Undefined for the moment until they are asked for. */
  comments?: CommentList
}
/** By post: those whose comments were opened. */
type Threads = StoreApi<Record<string, Thread>>

const Place = createContext<Threads | null>(null)

/** For a page with posts. `openAtStart`: the post whose comments are open when the page opens. */
export function useThreads(openAtStart?: string) {
  const [threads] = useState<Threads>(() => createStore(() => (openAtStart ? { [openAtStart]: { open: true } } : {})))
  return {
    threads,
    /** Reads the open comments again. Closed ones are forgotten: they are read anew once they are opened. */
    async refreshOrThrow() {
      threads.setState((all) => Object.fromEntries(Object.entries(all).filter(([, { open }]) => open)), true)
      await Promise.all(Object.values(threads.getState()).map(({ comments }) => comments?.refreshOrThrow().catch(unlessGone)))
    },
  }
}

/** The post was deleted, or hidden from this person: whatever lists it finds that out by itself. */
function unlessGone(error: unknown) {
  if (!(error instanceof ApiError && error.status === 404)) throw error
}

type Props = {
  threads: Threads
  /** All that the page has, also those that it doesn't show at the moment. */
  posts: readonly Post[]
  children: ReactNode
}

/** Around the posts of a page. */
export function ThreadsOf({ threads, posts, children }: Props) {
  const opened = useStore(threads, useShallow((all) => Object.keys(all)))
  return (
    <Place value={threads}>
      {children}
      {posts.map(({ id }) => opened.includes(id) && <Reader key={id} postId={id} threads={threads} />)}
    </Place>
  )
}

/** Reads the comments of a post, for as long as the page has that. */
const Reader = memo(function Reader({ postId, threads }: { postId: string; threads: Threads }) {
  const comments = useComments(postId)
  useLayoutEffect(() => {
    threads.setState(({ [postId]: thread }) => (thread ? { [postId]: { ...thread, comments } } : {}))
  })
  useEffect(
    () => () => threads.setState((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== postId)), true),
    [postId, threads],
  )
  return null
})

/** The comments of one post, wherever that is drawn. */
export function useThread(postId: string) {
  const threads = use(Place)
  if (!threads) throw new Error('A post needs <ThreadsOf> around it')
  const thread = useStore(threads, (all) => all[postId])
  return {
    open: thread?.open === true,
    comments: thread?.comments,
    toggle: () => threads.setState(({ [postId]: now }) => ({ [postId]: { ...now, open: !now?.open } })),
  }
}
