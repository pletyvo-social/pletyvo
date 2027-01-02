import { errorText } from '@pletyvo/api-client/api'
import type { FriendSummary, FriendView } from '@pletyvo/types'
import { useEffect, useState } from 'react'
import { acceptFriend, dropFriendRequest, refreshFriendSummary, unfriend, useFriendList } from './friends'
import { openConversation } from './messages/api'
import { messagingErrorText } from './messages/errors'
import { serverOf } from './views'

export type FriendTab = 'friends' | 'incoming' | 'outgoing'
export const FRIEND_TABS: readonly FriendTab[] = ['friends', 'incoming', 'outgoing']

/** Wait this long after the last keystroke before searching. */
const SEARCH_DELAY = 300
/** Servers shown before "N more". */
const SERVERS = 3

function pathOf(tab: FriendTab, query: string, server: string) {
  if (tab !== 'friends') return `/friends/requests?direction=${tab}&limit=50`
  const params = new URLSearchParams({ limit: '50' })
  if (query) params.set('query', query)
  if (server) params.set('server', server)
  return `/friends?${params}`
}

const handleOf = (friend: FriendView) => friend.actor.handle ?? friend.actor.username ?? ''

/**
 * The user's friends and the requests they got and sent, a tab each, with
 * what can be done about each person: a step answers whether it went through,
 * and if not, `errorOf` says why at the one it was about. `ownHandle` is the
 * user's own; `open` goes to a page of the app.
 */
export function useFriends(ownHandle: string, open: (path: string) => void) {
  const [tab, setTab] = useState<FriendTab>('friends')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [server, setServer] = useState('')
  const { loaded, retry, refreshOrThrow, loadMore, change } = useFriendList(pathOf(tab, query, server))
  const [error, setError] = useState<{ id: string; text: string } | null>(null)
  // Every row with an answer still on its way, so one row settling doesn't unlock another.
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    const value = search.trim()
    const timer = setTimeout(() => setQuery(value), SEARCH_DELAY)
    return () => clearTimeout(timer)
  }, [search])

  async function act(friend: FriendView, step: () => Promise<unknown>, after: 'gone' | 'friends'): Promise<boolean> {
    const { id } = friend.actor
    setError(null)
    setBusyIds((ids) => new Set(ids).add(id))
    try {
      await change(friend, step, after)
      void refreshFriendSummary()
      return true
    } catch (failure) {
      setError({ id, text: errorText(failure) })
      return false
    } finally {
      setBusyIds((ids) => {
        const rest = new Set(ids)
        rest.delete(id)
        return rest
      })
    }
  }

  return {
    tab,
    choose: (next: FriendTab) => {
      setError(null)
      setTab(next)
    },
    search,
    setSearch,
    /** Only friends on this server; empty for all. */
    server,
    /** Chosen once more, the server isn't any more. */
    chooseServer: (domain: string) => setServer((now) => (now === domain ? '' : domain)),
    /** Only some of the friends are asked for. */
    filtering: tab === 'friends' && (query !== '' || server !== ''),
    loaded,
    retry,
    refreshOrThrow,
    loadMore,
    isBusy: (friend: FriendView) => busyIds.has(friend.actor.id),
    errorOf: (friend: FriendView) => (error?.id === friend.actor.id ? error.text : ''),
    accept: (friend: FriendView) => act(friend, () => acceptFriend(handleOf(friend)), 'friends'),
    decline: (friend: FriendView) => act(friend, () => dropFriendRequest(handleOf(friend), 'incoming'), 'gone'),
    cancel: (friend: FriendView) => act(friend, () => dropFriendRequest(handleOf(friend), 'outgoing'), 'gone'),
    end: (friend: FriendView) => act(friend, () => unfriend(handleOf(friend)), 'gone'),
    /** Opens the conversation with a friend (made if new) and goes to it. */
    write: async (friend: FriendView) => {
      setError(null)
      try {
        open(`/messages/${(await openConversation(handleOf(friend))).id}`)
      } catch (failure) {
        const remote = serverOf(friend.actor.handle) !== serverOf(ownHandle)
        setError({ id: friend.actor.id, text: messagingErrorText(failure, { remote }) })
      }
    },
  }
}

/** The servers of friends to choose from, and how many more there are until one asks for all. */
export function serversShown(servers: FriendSummary['servers'], chosen: string, all: boolean) {
  // "1 more" takes as much room as the server itself: show it instead.
  const collapsed = !all && servers.length > SERVERS + 1
  let shown = collapsed ? servers.slice(0, SERVERS) : servers
  // The chosen server stays in sight, even past the first few.
  if (collapsed && chosen && !shown.some(({ domain }) => domain === chosen))
    shown = [...shown, ...servers.filter(({ domain }) => domain === chosen)]
  return { shown, rest: servers.length - shown.length }
}
