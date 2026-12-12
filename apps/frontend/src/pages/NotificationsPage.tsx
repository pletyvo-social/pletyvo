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
  type NotificationTab,
  readAllNotifications,
  useNotifications,
  withAllRead,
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
  const [state, setState] = useState<{ key: string; list: List }>({ key: '', list: { status: 'loading' } })
  // The load a "Show more" belongs to: a later load drops its answer.
  const current = useRef(key)

  useEffect(() => {
    current.current = key
    let live = true
    fetchNotifications({ tab }).then(
      (first) => live && setState({ key, list: { status: 'ready', page: first, more: 'idle' } }),
      (error: unknown) => live && setState({ key, list: { status: 'failed', error } }),
    )
    return () => {
      live = false
    }
  }, [tab, key])

  const list: List = state.key === key ? state.list : { status: 'loading' }

  function change(update: (items: NotificationView[]) => NotificationView[]) {
    setState((s) =>
      s.list.status === 'ready' ? { ...s, list: { ...s.list, page: { ...s.list.page, items: update(s.list.page.items) } } } : s,
    )
  }

  async function more() {
    if (list.status !== 'ready' || !list.page.nextCursor || list.more === 'loading') return
    const forKey = key
    setState((s) => (s.list.status === 'ready' ? { ...s, list: { ...s.list, more: 'loading' } } : s))
    try {
      const next = await fetchNotifications({ tab, cursor: list.page.nextCursor })
      if (current.current !== forKey) return
      setState((s) => {
        if (s.key !== forKey || s.list.status !== 'ready') return s
        const shown = new Set(s.list.page.items.map((item) => item.id))
        const items = [...s.list.page.items, ...next.items.filter((item) => !shown.has(item.id))]
        return { key: forKey, list: { status: 'ready', page: { items, nextCursor: next.nextCursor }, more: 'idle' } }
      })
    } catch {
      if (current.current === forKey)
        setState((s) => (s.list.status === 'ready' ? { ...s, list: { ...s.list, more: 'failed' } } : s))
    }
  }

  return { list, more, change, retry: () => setAttempt((n) => n + 1) }
}

/** All of the user's notifications, by kind, with older ones on request. */
export function NotificationsPage() {
  const { t } = useTranslation()
  const { profile } = useMyProfile()
  const { count } = useNotifications()
  const [tab, setTab] = useState<NotificationTab>('all')
  const notifications = useNotificationList(tab)
  const [error, setError] = useState('')
  const { list } = notifications
  const items = list.status === 'ready' ? list.page.items : []

  async function markAll() {
    if (items.length === 0) return
    setError('')
    // The newest line shown: one that arrives meanwhile stays unread.
    const upTo = items[0].id
    try {
      await readAllNotifications(upTo)
      notifications.change((all) => withAllRead(all, upTo))
    } catch (failure) {
      setError(errorText(failure))
    }
  }

  async function dismiss(view: NotificationView) {
    setError('')
    try {
      await dismissNotification(view)
      notifications.change((all) => all.filter((item) => item.id !== view.id))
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
                onChange={(next) => notifications.change((all) => all.map((item) => (item.id === next.id ? next : item)))}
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
