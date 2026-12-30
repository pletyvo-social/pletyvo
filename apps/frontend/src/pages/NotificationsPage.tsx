import { errorText } from '@pletyvo/api-client/api'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { dismissNotification, type NotificationTab, readAllNotifications, useNotifications, withMarks } from '@pletyvo/core/notifications'
import { useNotificationList } from '@pletyvo/core/useNotificationList'
import type { NotificationView } from '@pletyvo/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { FilterTabs } from '../components/FilterTabs'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { NotificationRow } from '../components/NotificationRow'
import page from './Page.module.css'
import styles from './NotificationsPage.module.css'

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
