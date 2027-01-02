import { errorText } from '@pletyvo/api-client/api'
import {
  acceptFriend,
  dropFriendRequest,
  FRIEND_QUERY_MAX,
  refreshFriendSummary,
  unfriend,
  useFriendList,
  useFriendSummary,
} from '@pletyvo/core/friends'
import { openConversation } from '@pletyvo/core/messages/api'
import { messagingErrorText } from '@pletyvo/core/messages/errors'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { useFormatRelative } from '@pletyvo/core/time'
import { actorName, serverOf } from '@pletyvo/core/views'
import type { FriendSummary, FriendView } from '@pletyvo/types'
import { type KeyboardEvent, useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { ActorLink } from '../components/ActorLink'
import { AddFriendDialog } from '../components/AddFriendDialog'
import { ActorAvatar } from '../components/ActorAvatar'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { Menu } from '../components/Menu'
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
  const { loaded, retry, loadMore, change } = useFriendList(pathOf(tab, query, server))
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
  const tabIds = useId()

  useEffect(() => {
    const value = search.trim()
    const timer = setTimeout(() => setQuery(value), SEARCH_DELAY)
    return () => clearTimeout(timer)
  }, [search])

  async function act(friend: FriendView, step: () => Promise<unknown>, after: 'gone' | 'friends') {
    setRowError(null)
    setBusyIds((ids) => new Set(ids).add(friend.actor.id))
    try {
      await change(friend, step, after)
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

          {loaded.status !== 'ready' ? (
            <LoadState
              failed={loaded.status === 'failed'}
              message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
              onRetry={retry}
            />
          ) : loaded.data.items.length === 0 && !loaded.data.cursor ? (
            <div className={styles.empty}>
              <Icon name={filtering ? 'search' : tab === 'friends' ? 'userPlus' : 'clock'} size={28} />
              <p className={styles.emptyTitle}>{filtering ? t('friends.noMatches.title') : t(`friends.empty.${tab}.title`)}</p>
              <p className={page.mutedText}>{filtering ? t('friends.noMatches.body') : t(`friends.empty.${tab}.body`)}</p>
            </div>
          ) : (
            <>
              <ul className={styles.list}>
                {loaded.data.items.map((friend) => {
                  const name = actorName(friend.actor)
                  const theirServer = serverOf(friend.actor.handle)
                  const remote = theirServer !== undefined && theirServer !== ownServer
                  // A request accepted here stays in its place, marked, until the list is read again.
                  const nowFriends = friend.friendship === 'friends'
                  const busy = busyIds.has(friend.actor.id)
                  return (
                    <li key={friend.actor.id} className={styles.row}>
                      <ActorAvatar actor={friend.actor} size={48} />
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
                                onClick={() => void act(friend, () => dropFriendRequest(handleOf(friend), 'incoming'), 'gone')}
                              >
                                {t('friends.decline')}
                              </Button>
                              {/* The server refuses a tie with someone banned; turning them down still works. */}
                              {!friend.actor.banned && (
                                <Button
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => void act(friend, () => acceptFriend(handleOf(friend)), 'friends')}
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
                            onClick={() => void act(friend, () => dropFriendRequest(handleOf(friend), 'outgoing'), 'gone')}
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
              {loaded.data.cursor && (
                <div className={styles.more}>
                  {loaded.data.more === 'failed' && (
                    <span role="alert" className={styles.error}>
                      {errorText(loaded.data.moreError)}
                    </span>
                  )}
                  <Button variant="secondary" disabled={loaded.data.more === 'loading'} onClick={loadMore}>
                    {loaded.data.more === 'failed' ? t('app.retry') : t('friends.more')}
                  </Button>
                </div>
              )}
            </>
          )}
        </Card>
      </main>

      <aside className={page.aside} data-waiting={loaded.status === 'loading' || undefined}>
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
        onChanged={retry}
      />

      <ConfirmDialog
        open={removing !== null}
        title={t('friends.removeTitle', { name: removing ? actorName(removing.actor) : '' })}
        confirmLabel={t('friends.removeConfirm')}
        onConfirm={() => {
          const friend = removing
          setRemoving(null)
          if (friend) void act(friend, () => unfriend(handleOf(friend)), 'gone')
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
