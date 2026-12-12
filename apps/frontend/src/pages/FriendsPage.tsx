import { type FormEvent, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { FilterTabs } from '../components/FilterTabs'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { Menu } from '../components/Menu'
import { TextField } from '../components/TextField'
import { api, errorText } from '../lib/api'
import { acceptFriend, askFriend, dropFriendRequest, unfriend } from '../lib/friends'
import { initialOf, useMyProfile } from '../lib/myProfile'
import { actorName, avatarColorOf, type FriendView, type Page } from '../lib/views'
import page from './Page.module.css'
import styles from './FriendsPage.module.css'

type Tab = 'friends' | 'incoming' | 'outgoing'

const PATHS: Record<Tab, string> = {
  friends: '/friends?limit=50',
  incoming: '/friends/requests?direction=incoming&limit=50',
  outgoing: '/friends/requests?direction=outgoing&limit=50',
}

type List = { status: 'loading' } | { status: 'failed'; error: unknown } | { status: 'ready'; page: Page<FriendView> }

/** One tab's people, page after page. */
function useFriendList(tab: Tab, version: number) {
  // `gen` is the load that filled the list: a tab left and opened again gets the same key but a new load.
  const [state, setState] = useState<{ key: string; gen: number; list: List }>({ key: '', gen: 0, list: { status: 'loading' } })
  const [attempt, setAttempt] = useState(0)
  const [extra, setExtra] = useState<{ key: string; gen: number; busy: boolean; error: unknown }>({
    key: '',
    gen: 0,
    busy: false,
    error: null,
  })
  // Counts every fresh load, so a late "Show more" from an earlier one is dropped.
  const generation = useRef(0)
  const key = `${tab}#${version}#${attempt}`

  useEffect(() => {
    let live = true
    const gen = (generation.current += 1)
    api<Page<FriendView>>(PATHS[tab]).then(
      (page) => live && setState({ key, gen, list: { status: 'ready', page } }),
      (error: unknown) => live && setState({ key, gen, list: { status: 'failed', error } }),
    )
    return () => {
      live = false
    }
  }, [tab, key])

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
      const next = await api<Page<FriendView>>(`${PATHS[tab]}&cursor=${list.page.nextCursor}`)
      if (generation.current !== at) return
      setState((s) => {
        if (s.key !== forKey || s.gen !== at || s.list.status !== 'ready') return s
        const shown = new Set(s.list.page.items.map((f) => f.actor.id))
        const items = [...s.list.page.items, ...next.items.filter((f) => !shown.has(f.actor.id))]
        return { key: forKey, gen: at, list: { status: 'ready', page: { items, nextCursor: next.nextCursor } } }
      })
      setExtra({ key: forKey, gen: at, busy: false, error: null })
    } catch (error) {
      if (generation.current === at) setExtra({ key: forKey, gen: at, busy: false, error })
    }
  }

  return {
    list,
    loadingMore,
    moreError,
    retry: () => setAttempt((n) => n + 1),
    more,
    /**
     * Takes someone out of the list (accepted, declined, removed). When that
     * was the last one shown and the server has more, reads the next page.
     */
    drop: (id: string) => {
      setState((s) =>
        s.list.status === 'ready'
          ? { ...s, list: { status: 'ready', page: { ...s.list.page, items: s.list.page.items.filter((f) => f.actor.id !== id) } } }
          : s,
      )
      if (list.status === 'ready' && list.page.nextCursor && list.page.items.every((f) => f.actor.id === id)) void more()
    },
  }
}

/** The user's friends, the requests they got and sent, and a way to ask someone. */
export function FriendsPage() {
  const { t } = useTranslation()
  const { profile: mine } = useMyProfile()
  const [tab, setTab] = useState<Tab>('friends')
  // Bumped when a change on one tab changes another (a request accepted).
  const [version, setVersion] = useState(0)
  const people = useFriendList(tab, version)
  const [removing, setRemoving] = useState<FriendView | null>(null)
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null)

  async function act(friend: FriendView, step: () => Promise<unknown>) {
    setRowError(null)
    try {
      await step()
      people.drop(friend.actor.id)
    } catch (failure) {
      setRowError({ id: friend.actor.id, text: errorText(failure) })
    }
  }

  const handleOf = (friend: FriendView) => friend.actor.handle ?? friend.actor.username ?? ''

  return (
    <main className={page.stack}>
      <h1 className={styles.title}>{t('friends.title')}</h1>

      <AddFriend
        ownHandle={mine.handle}
        onAsked={(result) => {
          setTab(result.friendship === 'friends' ? 'friends' : 'outgoing')
          setVersion((v) => v + 1)
        }}
      />

      <FilterTabs<Tab>
        label={t('friends.tabsLabel')}
        value={tab}
        onChange={(value) => {
          setRowError(null)
          setTab(value)
        }}
        options={[
          { value: 'friends', label: t('friends.tabs.friends') },
          { value: 'incoming', label: t('friends.tabs.incoming') },
          { value: 'outgoing', label: t('friends.tabs.outgoing') },
        ]}
      />

      {people.list.status !== 'ready' ? (
        <LoadState
          failed={people.list.status === 'failed'}
          message={people.list.status === 'failed' ? errorText(people.list.error) : undefined}
          onRetry={people.retry}
        />
      ) : people.list.page.items.length === 0 && !people.list.page.nextCursor ? (
        <Card className={styles.empty}>
          <Icon name={tab === 'friends' ? 'userPlus' : 'clock'} size={28} />
          <p className={styles.emptyTitle}>{t(`friends.empty.${tab}.title`)}</p>
          <p className={page.mutedText}>{t(`friends.empty.${tab}.body`)}</p>
        </Card>
      ) : (
        <Card padded={false}>
          <ul className={styles.list}>
            {people.list.page.items.map((friend) => {
              const name = actorName(friend.actor)
              return (
                <li key={friend.actor.id} className={styles.row}>
                  <Avatar
                    initial={initialOf(name)}
                    color={avatarColorOf(friend.actor.handle ?? friend.actor.id)}
                    src={friend.actor.avatar?.smallUrl}
                    size={48}
                  />
                  <div className={styles.info}>
                    <Link to={`/u/${friend.actor.username}`} className={styles.name}>
                      {name}
                    </Link>
                    <span className={page.mutedText}>{friend.actor.handle}</span>
                    {rowError?.id === friend.actor.id && (
                      <span role="alert" className={styles.error}>
                        {rowError.text}
                      </span>
                    )}
                  </div>
                  <div className={styles.actions}>
                    {tab === 'incoming' && (
                      <>
                        <Button
                          size="sm"
                          onClick={() =>
                            void act(friend, async () => {
                              await acceptFriend(handleOf(friend))
                              setVersion((v) => v + 1)
                              setTab('friends')
                            })
                          }
                        >
                          {t('friends.accept')}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void act(friend, () => dropFriendRequest(handleOf(friend), tab))}
                        >
                          {t('friends.decline')}
                        </Button>
                      </>
                    )}
                    {tab === 'outgoing' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void act(friend, () => dropFriendRequest(handleOf(friend), tab))}
                      >
                        {t('friends.cancelRequest')}
                      </Button>
                    )}
                    {tab === 'friends' && (
                      <Menu
                        label={t('friends.rowMenu', { name })}
                        items={[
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
        </Card>
      )}

      <ConfirmDialog
        open={removing !== null}
        title={t('friends.removeTitle', { name: removing ? actorName(removing.actor) : '' })}
        confirmLabel={t('friends.removeConfirm')}
        onConfirm={() => {
          const friend = removing
          setRemoving(null)
          if (friend) void act(friend, () => unfriend(handleOf(friend)))
        }}
        onCancel={() => setRemoving(null)}
      >
        <p>{t('friends.removeBody')}</p>
      </ConfirmDialog>
    </main>
  )
}

/** Asks someone by their address: `olena` here, or `@olena@server`. */
function AddFriend({ ownHandle, onAsked }: { ownHandle: string; onAsked: (result: FriendView) => void }) {
  const { t } = useTranslation()
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  async function submit(e: FormEvent) {
    e.preventDefault()
    const value = address.trim()
    if (!value) return
    setBusy(true)
    setError('')
    setDone('')
    try {
      const result = await askFriend(value)
      const name = actorName(result.actor)
      setDone(result.friendship === 'friends' ? t('friends.nowFriends', { name }) : t('friends.sent', { name }))
      setAddress('')
      onAsked(result)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardTitle>{t('friends.addTitle')}</CardTitle>
      <form className={styles.add} onSubmit={(e) => void submit(e)}>
        <TextField
          label={t('friends.addressLabel')}
          placeholder={t('friends.addressPlaceholder')}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          error={error || undefined}
          hint={t('friends.yourAddress', { handle: ownHandle })}
          className={styles.addField}
        />
        <Button type="submit" disabled={busy || !address.trim()}>
          {t('friends.send')}
        </Button>
      </form>
      {done && (
        <p role="status" className={styles.done}>
          {done}
        </p>
      )}
    </Card>
  )
}
