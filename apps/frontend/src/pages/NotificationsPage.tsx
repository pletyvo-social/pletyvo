import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { FilterTabs } from '../components/FilterTabs'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { NotificationRow } from '../components/NotificationRow'
import { errorText } from '../lib/api'
import { useMyProfile } from '../lib/myProfile'
import {
  dismissNotification,
  fetchNotifications,
  fetchShown,
  type NotificationTab,
  notificationsNow,
  readAllNotifications,
  useNotifications,
  withMarks,
  withShown,
} from '../lib/notifications'
import type { NotificationView, Page } from '../lib/views'
import page from './Page.module.css'
import styles from './NotificationsPage.module.css'

type List =
  | { status: 'loading' }
  | { status: 'failed'; error: unknown }
  | { status: 'ready'; page: Page<NotificationView>; more: 'idle' | 'loading' | 'failed' }

/** One tab's notifications, page after page. */
function useNotificationList(tab: NotificationTab) {
  const [attempt, setAttempt] = useState(0)
  const key = `${tab}#${attempt}`
  // `load` numbers each first-page load: `key` comes back when the user returns to a tab, `load` never does.
  // `seen`: the store's `changes` when the lines shown were read.
  const [state, setState] = useState<{ key: string; load: number; seen: number; list: List }>({
    key: '',
    load: 0,
    seen: 0,
    list: { status: 'loading' },
  })
  // The latest first-page load: a "Show more" begun under an earlier one drops its answer.
  const loads = useRef(0)
  // The load whose lines are being read again (0 for none): one read at a time, the changes meanwhile wait for it.
  const rereading = useRef(0)
  const { changes } = useNotifications()

  useEffect(() => {
    const load = ++loads.current
    const seen = notificationsNow().changes
    let live = true
    fetchNotifications({ tab }).then(
      (first) => live && setState({ key, load, seen, list: { status: 'ready', page: first, more: 'idle' } }),
      (error: unknown) => live && setState({ key, load, seen, list: { status: 'failed', error } }),
    )
    return () => {
      live = false
    }
  }, [tab, key])

  // Lines came or went since the ones shown were read (one withdrawn, read in a tab
  // that was hidden): read them again, down to the last one shown, new ones on top.
  useEffect(() => {
    const { load, seen, list: shown } = state
    if (shown.status !== 'ready' || load !== loads.current || seen === changes || rereading.current === load) return
    rereading.current = load
    const downTo = shown.page.nextCursor
    // A failure waits for the next change (the minute poll while offline).
    const settle = (fresh: NotificationView[] | null) => {
      if (rereading.current === load) rereading.current = 0
      setState((s) =>
        s.load === load && s.list.status === 'ready'
          ? { ...s, seen: changes, list: fresh ? { ...s.list, page: withShown(s.list.page, fresh, downTo) } : s.list }
          : s,
      )
    }
    fetchShown(tab, shown.page).then(settle, () => settle(null))
  }, [state, changes, tab])

  const list: List = state.key === key ? state.list : { status: 'loading' }

  function change(update: (items: NotificationView[]) => NotificationView[]) {
    setState((s) =>
      s.list.status === 'ready' ? { ...s, list: { ...s.list, page: { ...s.list.page, items: update(s.list.page.items) } } } : s,
    )
  }

  async function more() {
    if (list.status !== 'ready' || !list.page.nextCursor || list.more === 'loading') return
    // `list` is ready, so it is `state.list` and `state.load` is the load it came from.
    const forLoad = state.load
    setState((s) => (s.load === forLoad && s.list.status === 'ready' ? { ...s, list: { ...s.list, more: 'loading' } } : s))
    try {
      const next = await fetchNotifications({ tab, cursor: list.page.nextCursor })
      if (loads.current !== forLoad) return
      setState((s) => {
        if (s.load !== forLoad || s.list.status !== 'ready') return s
        const shown = new Set(s.list.page.items.map((item) => item.id))
        const items = [...s.list.page.items, ...next.items.filter((item) => !shown.has(item.id))]
        return { ...s, list: { status: 'ready', page: { items, nextCursor: next.nextCursor }, more: 'idle' } }
      })
    } catch {
      if (loads.current === forLoad)
        setState((s) => (s.load === forLoad && s.list.status === 'ready' ? { ...s, list: { ...s.list, more: 'failed' } } : s))
    }
  }

  return { list, more, change, retry: () => setAttempt((n) => n + 1) }
}

/** All of the user's notifications, by kind, with older ones on request. */
export function NotificationsPage() {
  const { t } = useTranslation()
  const { profile } = useMyProfile()
  // Read here, in another tab or in the bell: the marks lie over every page loaded.
  const { count, marks } = useNotifications()
  const [tab, setTab] = useState<NotificationTab>('all')
  const notifications = useNotificationList(tab)
  const [error, setError] = useState('')
  const { list } = notifications
  const items = list.status === 'ready' ? withMarks(list.page.items, marks) : []

  async function markAll() {
    if (items.length === 0) return
    setError('')
    // The newest line shown: one that arrives meanwhile stays unread.
    const upTo = items[0].id
    try {
      await readAllNotifications(upTo)
    } catch (failure) {
      setError(errorText(failure))
    }
  }

  async function dismiss(view: NotificationView) {
    setError('')
    try {
      await dismissNotification(view)
    } catch (failure) {
      setError(errorText(failure))
    }
  }

  return (
    <main className={page.stack}>
      <div className={styles.head}>
        <h1 className={styles.title}>{t('notifications.title')}</h1>
        {tab === 'all' && (
          <Button
            size="sm"
            variant="secondary"
            disabled={items.length === 0 || ((count ?? 0) === 0 && items.every((item) => item.read))}
            onClick={() => void markAll()}
          >
            {t('notifications.markAllRead')}
          </Button>
        )}
      </div>

      <div className={styles.tabs}>
        <FilterTabs<NotificationTab>
          label={t('notifications.tabsLabel')}
          value={tab}
          onChange={(value) => {
            setError('')
            setTab(value)
          }}
          options={[
            { value: 'all', label: t('notifications.tabs.all') },
            { value: 'friends', label: t('notifications.tabs.friends') },
            { value: 'groups', label: t('notifications.tabs.groups') },
          ]}
        />
      </div>

      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}

      {list.status !== 'ready' ? (
        <LoadState
          failed={list.status === 'failed'}
          message={list.status === 'failed' ? errorText(list.error) : undefined}
          onRetry={notifications.retry}
        />
      ) : items.length === 0 && !list.page.nextCursor ? (
        <Card className={styles.empty}>
          <Icon name="bell" size={28} />
          <p className={styles.emptyTitle}>{t('notifications.empty.title')}</p>
          <p className={page.mutedText}>{t('notifications.empty.body')}</p>
        </Card>
      ) : (
        <Card padded={false}>
          <ul className={styles.list}>
            {items.map((view) => (
              <NotificationRow
                key={view.id}
                view={view}
                myHandle={profile.handle}
                onChange={(id, change) => notifications.change((all) => all.map((item) => (item.id === id ? { ...item, ...change } : item)))}
                onDismiss={(next) => void dismiss(next)}
              />
            ))}
          </ul>
        </Card>
      )}

      {list.status === 'ready' && list.page.nextCursor && (
        <div className={styles.more}>
          <Button variant="secondary" onClick={() => void notifications.more()} disabled={list.more === 'loading'}>
            {list.more === 'loading' ? t('app.loading') : list.more === 'failed' ? t('app.retry') : t('notifications.more')}
          </Button>
        </div>
      )}
    </main>
  )
}
