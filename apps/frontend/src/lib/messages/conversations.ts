import { useCallback, useEffect, useRef, useState } from 'react'
import { type Conversation, listConversations } from './api'
import { onMessageEvent } from './events'

/*
 * The person's chats, or the requests that wait for them: newest activity
 * first, a page at a time, read again (quietly) when the live stream says
 * something changed.
 */

const PAGE = 20
/** Read again at most this often while events come in a burst. */
const SETTLE_MS = 300

export type ConversationList = {
  status: 'loading' | 'ready' | 'failed'
  error: unknown
  items: Conversation[]
  more: 'idle' | 'loading' | 'failed' | 'done'
  loadMore: () => void
  retry: () => void
  /** Reads again, keeping what's shown meanwhile. */
  reload: () => void
}

type State = Omit<ConversationList, 'loadMore' | 'retry' | 'reload'> & { list: string; cursor: string | null }

export function useConversations(list: 'chats' | 'requests'): ConversationList {
  const [state, setState] = useState<State>({ list, status: 'loading', error: null, items: [], more: 'idle', cursor: null })
  const asked = useRef(0)
  const shown = state.list === list ? state : { list, status: 'loading' as const, error: null, items: [], more: 'idle' as const, cursor: null }

  const read = useCallback(
    async (quiet: boolean, count: number) => {
      const mine = ++asked.current
      if (!quiet) setState({ list, status: 'loading', error: null, items: [], more: 'idle', cursor: null })
      try {
        const page = await listConversations(list, Math.min(50, Math.max(PAGE, count)))
        if (mine !== asked.current) return
        setState({ list, status: 'ready', error: null, items: page.items, more: page.nextCursor ? 'idle' : 'done', cursor: page.nextCursor })
      } catch (error) {
        if (mine !== asked.current) return
        if (!quiet) setState((now) => ({ ...now, list, status: 'failed', error }))
      }
    },
    [list],
  )

  useEffect(() => {
    void read(false, PAGE)
  }, [read])

  const countRef = useRef(0)
  countRef.current = shown.items.length

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = onMessageEvent((event) => {
      if (event.event === 'chat_key') return
      clearTimeout(timer)
      timer = setTimeout(() => void read(true, countRef.current), SETTLE_MS)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [read])

  const loadMore = () => {
    if (!state.cursor || state.more === 'loading' || state.list !== list) return
    const cursor = state.cursor
    setState((now) => ({ ...now, more: 'loading' }))
    listConversations(list, PAGE, cursor).then(
      (page) =>
        setState((now) =>
          now.list !== list
            ? now
            : {
                ...now,
                items: [...now.items, ...page.items.filter((item) => !now.items.some((known) => known.id === item.id))],
                cursor: page.nextCursor,
                more: page.nextCursor ? 'idle' : 'done',
              },
        ),
      () => setState((now) => ({ ...now, more: 'failed' })),
    )
  }

  return {
    status: shown.status,
    error: shown.error,
    items: shown.items,
    more: shown.more,
    loadMore,
    retry: () => void read(false, PAGE),
    reload: () => void read(true, countRef.current),
  }
}
