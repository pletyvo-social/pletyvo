import type { Conversation, Page } from '@pletyvo/types'
import { useList } from '../query/useList'
import { listConversations } from './api'
import { useRefreshOnEvents } from './useRefreshOnEvents'

/*
 * The person's chats, or the requests that wait for them: newest activity
 * first, a page at a time, read again (quietly) when the live stream says
 * something changed.
 */

const PAGE = 20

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

const NONE: Conversation[] = []

export function useConversations(list: 'chats' | 'requests'): ConversationList {
  const { loaded, restart, refresh, loadMore } = useList<Conversation>(['conversations', list], {
    first: (shown) => readShown(list, shown),
    next: (cursor) => listConversations(list, PAGE, cursor),
    idOf: (conversation) => conversation.id,
  })
  // A key, or a reaction, changes nothing the list shows.
  useRefreshOnEvents(list, refresh, ({ event }) => event !== 'group_chat' && event !== 'chat_key' && event !== 'message_reaction')

  const shown = loaded.status === 'ready' ? loaded.data : null
  return {
    status: loaded.status,
    error: loaded.status === 'failed' ? loaded.error : null,
    items: shown?.items ?? NONE,
    more: shown?.more ?? 'idle',
    loadMore,
    retry: restart,
    reload: () => void refresh(),
  }
}
