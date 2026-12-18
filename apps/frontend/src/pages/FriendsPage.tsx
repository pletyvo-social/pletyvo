import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { ActorLink } from '../components/ActorLink'
import { AddFriendDialog } from '../components/AddFriendDialog'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { Menu } from '../components/Menu'
import { api, errorText } from '../lib/api'
import {
  acceptFriend,
  dropFriendRequest,
  FRIEND_QUERY_MAX,
  refreshFriendSummary,
  unfriend,
  useFriendSummary,
} from '../lib/friends'
import { openConversation } from '../lib/messages/api'
import { initialOf, useMyProfile } from '../lib/myProfile'
import { useFormatRelative } from '../lib/time'
import { actorName, avatarColorOf, type FriendSummary, type FriendView, type Page, serverOf } from '../lib/views'
import { messagingErrorText } from './messages/errors'
import page from './Page.module.css'
import styles from './FriendsPage.module.css'

type Tab = 'friends' | 'incoming' | 'outgoing'
const TABS: Tab[] = ['friends', 'incoming', 'outgoing']

/** Wait this long after the last keystroke before searching. */
const SEARCH_DELAY = 300
/** Servers shown as chips before "N more". */
const SERVER_CHIPS = 3

function pathOf(tab: Tab, query: string, server: string) {
  if (tab !== 'friends') return `/friends/requests?direction=${tab}&limit=50`
  const params = new URLSearchParams({ limit: '50' })
  if (query) params.set('query', query)
  if (server) params.set('server', server)
  return `/friends?${params}`
}

type List = { status: 'loading' } | { status: 'failed'; error: unknown } | { status: 'ready'; page: Page<FriendView> }

/** One list of people, page after page. A new `path` or `version` reads it afresh. */
function useFriendList(path: string, version: number) {
  // `gen` is the load that filled the list: a tab left and opened again gets the same key but a new load.
  const [state, setState] = useState<{ key: string; gen: number; list: List }>({ key: '', gen: 0, list: { status: 'loading' } })
  const [attempt, setAttempt] = useState(0)
  const [extra, setExtra] = useState<{ key: string; gen: number; busy: boolean; error: unknown }>({
    key: '',
    gen: 0,
    busy: false,
    error: null,
  })
  // Numbers every fresh load and reload, so a reload's answer is dropped when another began
  // meanwhile. "Show more" goes by the number of the rows on screen: a load kept off them doesn't count.
  const generation = useRef(0)
  const key = `${path}#${version}#${attempt}`
  // The list on screen, for a reload asked for outside a render.
  const shown = useRef({ path, key, settled: false })
  // Counts reloads asked for: only the last one's answer is shown.
  const reloads = useRef(0)
  // A reload is under way: a change made meanwhile may be missing from its answer.
  const reloading = useRef(false)
  // A fresh load is on its way: its answer may predate a change saved meanwhile.
  const loading = useRef(false)
  // A change was saved while the list was loading: read it again once that answer lands.
  const refreshLater = useRef(false)
  // A change was saved over the rows on screen while a fresh load of them was under way:
  // loads up to this generation may predate it, so the read that followed decides.
  const staleLoad = useRef(0)

  useEffect(() => {
    let live = true
    const gen = (generation.current += 1)
    loading.current = true
    // A reload begun after this load may have answered first: keep its rows.
    // A change saved meanwhile may be missing from this answer: keep the rows it was saved over.
    const show = (list: List) => {
      if (!live) return
      loading.current = false
      const stale = staleLoad.current >= gen
      setState((s) => (s.key === key && (s.gen > gen || stale) ? s : { key, gen, list }))
    }
    api<Page<FriendView>>(path).then(
      (page) => show({ status: 'ready', page }),
      (error: unknown) => show({ status: 'failed', error }),
    )
    return () => {
      live = false
    }
  }, [path, key])

  useEffect(() => {
    shown.current = { path, key, settled: state.key === key }
  }, [path, key, state.key])

  /**
   * Reads the first page again. The rows shown stay until it arrives, and stay
   * if it fails; pages added with "Show more" are not read again.
   */
  const refresh = useCallback(() => {
    const { path: forPath, key: forKey, settled } = shown.current
    // Still loading: that answer is on its way.
    if (!settled) return
    const asked = (reloads.current += 1)
    const since = generation.current
    reloading.current = true
    api<Page<FriendView>>(forPath)
      .then(
        (page) => {
          // A later reload, or a new load of the list, began meanwhile: this answer may be older.
          if (reloads.current !== asked || generation.current !== since) return
          const gen = (generation.current += 1)
          setState((s) => (s.key === forKey ? { key: forKey, gen, list: { status: 'ready', page } } : s))
        },
        // Failed: the rows already shown stay.
        () => {},
      )
      .finally(() => {
        if (reloads.current === asked) reloading.current = false
      })
  }, [])

  // The load a change waited on has landed: now read the list again.
  useEffect(() => {
    if (state.key !== key || !refreshLater.current) return
    refreshLater.current = false
    refresh()
  }, [key, state.key, refresh])

  /**
   * A change was just saved. Reads the list on screen again if a read of it may
   * have missed the change: one under way, or one made since the change began (`moved`).
   */
  function saved(moved: boolean) {
    if (!moved && !reloading.current && !loading.current) return
    if (shown.current.settled) {
      // A fresh load under way over these rows may predate the change: only the read below may replace them.
      if (loading.current) staleLoad.current = generation.current
      refresh()
    }
    // Still loading: that answer may predate the change.
    else refreshLater.current = true
  }

  // Requests come in while the tab is in the background: read the list again on return.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [refresh])

  const list: List = state.key === key ? state.list : { status: 'loading' }
  // "Show more" state belongs to the load it was pressed on, not to a later one.
  const ownExtra = extra.key === key && extra.gen === state.gen
  const loadingMore = ownExtra && extra.busy
  const moreError = ownExtra ? extra.error : null

  /** Reads the page after the last one, and adds it to what is shown now. */
  async function more() {
    if (list.status !== 'ready' || !list.page.nextCursor || loadingMore) return
    const at = state.gen
    const forKey = key
    setExtra({ key: forKey, gen: at, busy: true, error: null })
    try {
      const next = await api<Page<FriendView>>(`${path}&cursor=${list.page.nextCursor}`)
      setState((s) => {
        // Only onto the rows it was asked from: a load or reload shown since has its own first page.
        if (s.key !== forKey || s.gen !== at || s.list.status !== 'ready') return s
        const shown = new Set(s.list.page.items.map((f) => f.actor.id))
        const items = [...s.list.page.items, ...next.items.filter((f) => !shown.has(f.actor.id))]
        return { key: forKey, gen: at, list: { status: 'ready', page: { items, nextCursor: next.nextCursor } } }
      })
      // Pressed again on a later load meanwhile: that press's state is its own.
      setExtra((e) => (e.key === forKey && e.gen === at ? { ...e, busy: false, error: null } : e))
    } catch (error) {
      setExtra((e) => (e.key === forKey && e.gen === at ? { ...e, busy: false, error } : e))
    }
  }

  return {
    /** Which load is shown: rows marked on one load don't carry over to the next. */
    loadKey: `${key}@${state.gen}`,
    list,
    loadingMore,
    moreError,
    retry: () => setAttempt((n) => n + 1),
    refresh,
    saved,
    more,
    /**
     * Takes someone out of the list (declined, taken back, removed). When that
     * was the last one shown and the server has more, reads the next page.
     */
    drop: (id: string, moved: boolean) => {
      setState((s) =>
        s.list.status === 'ready'
          ? { ...s, list: { status: 'ready', page: { ...s.list.page, items: s.list.page.items.filter((f) => f.actor.id !== id) } } }
          : s,
      )
      // A reload under way may have read the list before this change: ask again.
      saved(moved)
      if (list.status === 'ready' && list.page.nextCursor && list.page.items.every((f) => f.actor.id === id)) void more()
    },
  }
}

/** The user's friends, the requests they got and sent, and a way to ask someone. */
export function FriendsPage() {
  const { t } = useTranslation()
  const formatRelative = useFormatRelative()
  const { profile: mine } = useMyProfile()
  const ownServer = serverOf(mine.handle)
  const summary = useFriendSummary()
  const [tab, setTab] = useState<Tab>('friends')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [server, setServer] = useState('')
  // Bumped when the dialog changes who is on the lists.
  const [version, setVersion] = useState(0)
  const people = useFriendList(pathOf(tab, query, server), version)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<FriendView | null>(null)
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null)
  const navigate = useNavigate()
  /** Opens the conversation with a friend (made if new) and goes to it. */
  const write = (friend: FriendView) => {
    setRowError(null)
    openConversation(handleOf(friend)).then(
      (conversation) => void navigate(`/messages/${conversation.id}`),
      (failure: unknown) =>
        setRowError({
          id: friend.actor.id,
          text: messagingErrorText(failure, { remote: serverOf(friend.actor.handle) !== ownServer }),
        }),
    )
  }
  // Every row with an answer still on its way, so one row settling doesn't unlock another.
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())
  // Requests accepted here stay in place, marked, until the list is read again.
  const [accepted, setAccepted] = useState<{ load: string; ids: string[] }>({ load: '', ids: [] })
  const acceptedIds = accepted.load === people.loadKey ? accepted.ids : []
  // The load on screen now, for answers that arrive after the list was read again.
  const shownLoad = useRef(people.loadKey)
  useEffect(() => {
    shownLoad.current = people.loadKey
  }, [people.loadKey])
  const tabIds = useId()

  useEffect(() => {
    const value = search.trim()
    const timer = setTimeout(() => setQuery(value), SEARCH_DELAY)
    return () => clearTimeout(timer)
  }, [search])

  async function act(friend: FriendView, step: () => Promise<unknown>, then: 'drop' | 'accepted') {
    const load = people.loadKey
    setRowError(null)
    setBusyIds((ids) => new Set(ids).add(friend.actor.id))
    try {
      await step()
      // Read again since this began: that read may predate the change.
      const moved = shownLoad.current !== load
      if (then === 'drop') people.drop(friend.actor.id, moved)
      else {
        if (!moved) setAccepted((a) => ({ load, ids: [...(a.load === load ? a.ids : []), friend.actor.id] }))
        people.saved(moved)
      }
      void refreshFriendSummary()
    } catch (failure) {
      setRowError({ id: friend.actor.id, text: errorText(failure) })
    } finally {
      setBusyIds((ids) => {
        const rest = new Set(ids)
        rest.delete(friend.actor.id)
        return rest
      })
    }
  }

  function choose(next: Tab) {
    setRowError(null)
    setTab(next)
  }

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>) {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const next = TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length]
    choose(next)
    document.getElementById(`${tabIds}-${next}`)?.focus()
  }

  const handleOf = (friend: FriendView) => friend.actor.handle ?? friend.actor.username ?? ''
  const filtering = tab === 'friends' && (query !== '' || server !== '')

  return (
    <div className={page.withAside}>
      <main className={page.stack}>
        <div className={styles.head}>
          <h1 className={styles.title}>{t('friends.title')}</h1>
          <Button className={styles.addButton} onClick={() => setAdding(true)} aria-haspopup="dialog">
            <Icon name="userPlus" size={20} className={styles.addIcon} />
            <span className={styles.addLabel}>{t('friends.addTitle')}</span>
          </Button>
        </div>

        <div role="tablist" aria-label={t('friends.tabsLabel')} className={styles.tabs}>
          {TABS.map((value) => {
            const count = summary?.[value]
            return (
              <button
                key={value}
                id={`${tabIds}-${value}`}
                type="button"
                role="tab"
                aria-selected={tab === value}
                aria-controls={`${tabIds}-panel`}
                tabIndex={tab === value ? 0 : -1}
                className={styles.tab}
                onKeyDown={onTabKey}
                onClick={() => choose(value)}
              >
                {t(`friends.tabs.${value}`)}
                {/* Its place is kept while the counts load, so the tabs don't shift (not on a phone). */}
                <span className={styles.count} data-empty={count ? undefined : true} aria-hidden={count ? undefined : true}>
                  {count || ''}
                </span>
              </button>
            )
          })}
        </div>

        <Card padded={false} id={`${tabIds}-panel`} role="tabpanel" aria-labelledby={`${tabIds}-${tab}`}>
          {tab === 'friends' && (
            <FriendFilters summary={summary} search={search} onSearch={setSearch} server={server} onServer={setServer} />
          )}

          {people.list.status !== 'ready' ? (
            <LoadState
              failed={people.list.status === 'failed'}
              message={people.list.status === 'failed' ? errorText(people.list.error) : undefined}
              onRetry={people.retry}
            />
          ) : people.list.page.items.length === 0 && !people.list.page.nextCursor ? (
            <div className={styles.empty}>
              <Icon name={filtering ? 'search' : tab === 'friends' ? 'userPlus' : 'clock'} size={28} />
              <p className={styles.emptyTitle}>{filtering ? t('friends.noMatches.title') : t(`friends.empty.${tab}.title`)}</p>
              <p className={page.mutedText}>{filtering ? t('friends.noMatches.body') : t(`friends.empty.${tab}.body`)}</p>
            </div>
          ) : (
            <>
              <ul className={styles.list}>
                {people.list.page.items.map((friend) => {
                  const name = actorName(friend.actor)
                  const theirServer = serverOf(friend.actor.handle)
                  const remote = theirServer !== undefined && theirServer !== ownServer
                  const nowFriends = acceptedIds.includes(friend.actor.id)
                  const busy = busyIds.has(friend.actor.id)
                  return (
                    <li key={friend.actor.id} className={styles.row}>
                      <Avatar
                        initial={initialOf(name)}
                        color={avatarColorOf(friend.actor.handle ?? friend.actor.id)}
                        src={friend.actor.avatar?.smallUrl}
                        banned={friend.actor.banned}
                        size={48}
                      />
                      <div className={styles.info}>
                        <div className={styles.nameLine}>
                          <ActorLink actor={friend.actor} className={styles.name}>
                            {name}
                          </ActorLink>
                          {remote && <span className={styles.server}>{theirServer}</span>}
                        </div>
                        {tab === 'friends' ? (
                          <span className={page.mutedText}>{remote ? friend.actor.handle : `@${friend.actor.username}`}</span>
                        ) : (
                          <span className={page.mutedText}>
                            {nowFriends
                              ? t('friends.justNow')
                              : [
                                  t(tab === 'incoming' ? 'friends.wantsFriends' : 'friends.youAsked'),
                                  formatRelative(friend.since),
                                  friend.mutualFriends > 0 ? t('friends.mutual', { count: friend.mutualFriends }) : null,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                          </span>
                        )}
                        {friend.message && tab !== 'friends' && !nowFriends && <p className={styles.message}>{friend.message}</p>}
                        {rowError?.id === friend.actor.id && (
                          <span role="alert" className={styles.error}>
                            {rowError.text}
                          </span>
                        )}
                      </div>
                      <div className={styles.actions}>
                        {tab === 'incoming' &&
                          (nowFriends ? (
                            <span className={styles.nowFriends} role="status">
                              <Icon name="check" size={18} />
                              {t('friends.nowFriendsRow')}
                            </span>
                          ) : (
                            <>
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={busy}
                                onClick={() => void act(friend, () => dropFriendRequest(handleOf(friend), 'incoming'), 'drop')}
                              >
                                {t('friends.decline')}
                              </Button>
                              {/* The server refuses a tie with someone banned; turning them down still works. */}
                              {!friend.actor.banned && (
                                <Button
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => void act(friend, () => acceptFriend(handleOf(friend)), 'accepted')}
                                >
                                  {t('friends.accept')}
                                </Button>
                              )}
                            </>
                          ))}
                        {tab === 'outgoing' && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => void act(friend, () => dropFriendRequest(handleOf(friend), 'outgoing'), 'drop')}
                          >
                            {t('friends.cancelRequest')}
                          </Button>
                        )}
                        {tab === 'friends' && (
                          <Menu
                            label={t('friends.rowMenu', { name })}
                            items={[
                              { id: 'write', label: t('messages.write'), icon: 'messages', onSelect: () => write(friend) },
                              {
                                id: 'remove',
                                label: t('friends.remove'),
                                icon: 'userMinus',
                                onSelect: () => setRemoving(friend),
                              },
                            ]}
                          />
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
              {people.list.page.nextCursor && (
                <div className={styles.more}>
                  {people.moreError ? (
                    <span role="alert" className={styles.error}>
                      {errorText(people.moreError)}
                    </span>
                  ) : null}
                  <Button variant="secondary" disabled={people.loadingMore} onClick={() => void people.more()}>
                    {people.moreError ? t('app.retry') : t('friends.more')}
                  </Button>
                </div>
              )}
            </>
          )}
        </Card>
      </main>

      <aside className={page.aside} data-waiting={people.list.status === 'loading' || undefined}>
        <AddressCard handle={mine.handle} />
        {tab === 'friends' ? (
          summary && summary.servers.length > 0 && <ServersCard summary={summary} />
        ) : (
          <Card className={styles.wideOnly}>
            <CardTitle>{t('friends.requestsAsideTitle')}</CardTitle>
            <p className={page.mutedText}>{t('friends.requestsAsideBody')}</p>
          </Card>
        )}
      </aside>

      <AddFriendDialog
        open={adding}
        ownHandle={mine.handle}
        onClose={() => setAdding(false)}
        onChanged={() => setVersion((v) => v + 1)}
      />

      <ConfirmDialog
        open={removing !== null}
        title={t('friends.removeTitle', { name: removing ? actorName(removing.actor) : '' })}
        confirmLabel={t('friends.removeConfirm')}
        onConfirm={() => {
          const friend = removing
          setRemoving(null)
          if (friend) void act(friend, () => unfriend(handleOf(friend)), 'drop')
        }}
        onCancel={() => setRemoving(null)}
      >
        <p>{t('friends.removeBody')}</p>
      </ConfirmDialog>
    </div>
  )
}

/** Search among friends, and a choice of their servers when there are several. */
function FriendFilters({
  summary,
  search,
  onSearch,
  server,
  onServer,
}: {
  summary: FriendSummary | null
  search: string
  onSearch: (value: string) => void
  server: string
  onServer: (value: string) => void
}) {
  const { t } = useTranslation()
  const searchId = useId()
  const [expanded, setExpanded] = useState(false)
  const servers = summary?.servers ?? []
  // "1 more" takes as much room as the server itself: show it instead.
  const collapsed = !expanded && servers.length > SERVER_CHIPS + 1
  let shown = collapsed ? servers.slice(0, SERVER_CHIPS) : servers
  // The chosen server stays in sight, even past the first few.
  if (collapsed && server && !shown.some((s) => s.domain === server))
    shown = [...shown, ...servers.filter((s) => s.domain === server)]
  const rest = servers.length - shown.length

  return (
    <div className={styles.filters}>
      <div className={styles.search}>
        <Icon name="search" size={18} />
        <label htmlFor={searchId} className="visually-hidden">
          {t('friends.searchLabel')}
        </label>
        <input
          id={searchId}
          type="search"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          maxLength={FRIEND_QUERY_MAX}
          placeholder={t('friends.searchLabel')}
          autoComplete="off"
          enterKeyHint="search"
        />
      </div>
      {servers.length > 1 && (
        <div role="group" aria-label={t('friends.serversLabel')} className={styles.chips}>
          <button type="button" className={styles.chip} aria-pressed={server === ''} onClick={() => onServer('')}>
            {t('friends.allServers')}
          </button>
          {shown.map((s) => (
            <button
              key={s.domain}
              type="button"
              className={styles.chip}
              aria-pressed={server === s.domain}
              onClick={() => onServer(server === s.domain ? '' : s.domain)}
            >
              {s.domain}
            </button>
          ))}
          {rest > 0 && (
            <button type="button" className={styles.chip} onClick={() => setExpanded(true)}>
              {t('friends.moreServers', { count: rest })}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** The user's own address, to give to people, with a copy button. */
function AddressCard({ handle }: { handle: string }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle')
  // Where the server part starts: a long address wraps there, not in the middle of the name or server.
  const at = handle.indexOf('@', 1)

  useEffect(() => {
    if (copied !== 'done') return
    const timer = setTimeout(() => setCopied('idle'), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  async function copy() {
    try {
      await navigator.clipboard.writeText(handle)
      setCopied('done')
    } catch {
      setCopied('failed')
    }
  }

  return (
    <Card className={styles.addressCard}>
      <CardTitle>{t('friends.yourAddressTitle')}</CardTitle>
      <div className={styles.address}>
        <span className={styles.handle}>
          {at > 0 ? (
            <>
              {handle.slice(0, at)}
              <wbr />
              {handle.slice(at)}
            </>
          ) : (
            handle
          )}
        </span>
        <button
          type="button"
          className={styles.copy}
          onClick={() => void copy()}
          aria-label={t('friends.copyLabel')}
          title={t('friends.copyLabel')}
        >
          <Icon name={copied === 'done' ? 'check' : 'copy'} size={18} />
        </button>
      </div>
      <p className={`${page.mutedText} ${styles.addressBody}`}>{t('friends.yourAddressBody')}</p>
      <span role="status" className={copied === 'failed' ? styles.error : 'visually-hidden'}>
        {copied === 'done' ? t('friends.copied') : copied === 'failed' ? t('friends.copyFailed') : ''}
      </span>
    </Card>
  )
}

/** On which servers the user's friends are, and how many on each. */
function ServersCard({ summary }: { summary: FriendSummary }) {
  const { t } = useTranslation()
  return (
    <Card className={styles.wideOnly}>
      <CardTitle>{t('friends.serversTitle', { count: summary.servers.length })}</CardTitle>
      <ul className={styles.servers}>
        {summary.servers.map((s) => (
          <li key={s.domain}>
            <span className={styles.serverName}>
              {s.domain}
              {s.local && <span className={page.mutedText}>{t('friends.yourServer')}</span>}
            </span>
            <span className={page.mutedText}>{s.friends}</span>
          </li>
        ))}
      </ul>
    </Card>
  )
}
