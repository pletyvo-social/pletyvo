import { useCallback, useEffect, useRef, useState } from 'react'
import type { Page } from '../views'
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

/** The most a request for the list takes. */
const MOST = 50

/**
 * The first `count` conversations of `list`, a page at least, in as many
 * requests as that takes: a list read again keeps all it showed.
 */
export async function readShown(list: 'chats' | 'requests', count: number): Promise<Page<Conversation>> {
  const items: Conversation[] = []
  let cursor: string | null = null
  for (;;) {
    const page: Page<Conversation> = await listConversations(list, Math.min(MOST, Math.max(PAGE, count) - items.length), cursor ?? undefined)
    items.push(...page.items.filter((item) => !items.some((known) => known.id === item.id)))
    cursor = page.nextCursor
    if (!cursor || items.length >= count || page.items.length === 0) break
  }
  return { items, nextCursor: cursor }
}

export function useConversations(list: 'chats' | 'requests'): ConversationList {
  const [state, setState] = useState<State>({ list, status: 'loading', error: null, items: [], more: 'idle', cursor: null })
  const asked = useRef(0)
  const shown = state.list === list ? state : { list, status: 'loading' as const, error: null, items: [], more: 'idle' as const, cursor: null }

  const read = useCallback(
    async (quiet: boolean, count: number) => {
      const mine = ++asked.current
      if (!quiet) setState({ list, status: 'loading', error: null, items: [], more: 'idle', cursor: null })
      try {
        const page = await readShown(list, count)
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
      // A key, or a reaction, changes nothing the list shows.
      if (event.event === 'group_chat' || event.event === 'chat_key' || event.event === 'message_reaction') return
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
