import type { NotificationView } from '@pletyvo/types'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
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
import { useList } from '../lib/query/useList'
import page from './Page.module.css'
import styles from './NotificationsPage.module.css'

/** One tab's notifications, page after page. */
function useNotificationList(tab: NotificationTab) {
  const { changes } = useNotifications()
  /** The store's `changes` when the lines were last asked for, from the start or again. */
  const asked = useRef(0)
  const list = useList<NotificationView>(['notifications', tab], {
    first: () => {
      asked.current = notificationsNow().changes
      return fetchNotifications({ tab })
    },
    next: (cursor) => fetchNotifications({ tab, cursor }),
    idOf: (line) => line.id,
  })
  /** The list (its `start`) that is being read again, one read at a time: what changes meanwhile waits for it. */
  const [again, setAgain] = useState<number | null>(null)

  // Lines came or went since the ones shown were read (one withdrawn, read in a tab
  // that was hidden): read them again, down to the last one shown, new ones on top.
  const readAgain = useEffectEvent(async () => {
    const shown = list.now()
    if (!shown || again === shown.start || asked.current === changes) return
    asked.current = changes
    setAgain(shown.start)
    const downTo = shown.cursor
    const fresh = fetchShown(tab, { items: shown.items, nextCursor: downTo }).then((items) => ({ items, nextCursor: downTo }))
    await list
      .merge(fresh, (now, { items }) => ({ ...now, items: withShown({ items: now.items, nextCursor: now.cursor }, items, downTo).items }))
      // A failure waits for the next change (the minute poll while offline).
      .catch(() => undefined)
    setAgain((now) => (now === shown.start ? null : now))
  })
  useEffect(() => {
    void readAgain()
  }, [list.loaded, changes, again])

  return list
}

/** All of the user's notifications, by kind, with older ones on request. */
export function NotificationsPage() {
  const { t } = useTranslation()
  const { profile } = useMyProfile()
  // Read here, in another tab or in the bell: the marks lie over every page loaded.
  const { count, marks } = useNotifications()
  const [tab, setTab] = useState<NotificationTab>('all')
  const { loaded, restart, loadMore, edit } = useNotificationList(tab)
  const [error, setError] = useState('')
  const list = loaded.status === 'ready' ? loaded.data : null
  const items = list ? withMarks(list.items, marks) : []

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

      {!list ? (
        <LoadState
          failed={loaded.status === 'failed'}
          message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
          onRetry={restart}
        />
      ) : items.length === 0 && !list.cursor ? (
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
                onChange={(id, change) => edit((all) => all.map((item) => (item.id === id ? { ...item, ...change } : item)))}
                onDismiss={(next) => void dismiss(next)}
              />
            ))}
          </ul>
        </Card>
      )}

      {list?.cursor && (
        <div className={styles.more}>
          <Button variant="secondary" onClick={loadMore} disabled={list.more === 'loading'}>
            {list.more === 'loading' ? t('app.loading') : list.more === 'failed' ? t('app.retry') : t('notifications.more')}
          </Button>
        </div>
      )}
    </main>
  )
}
