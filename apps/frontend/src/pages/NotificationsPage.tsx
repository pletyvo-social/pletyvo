import { errorText } from '@pletyvo/api-client/api'
import { useMyProfile } from '@pletyvo/core/myProfile'
import type { NotificationTab } from '@pletyvo/core/notifications'
import { NOTIFICATION_TABS, useNotificationPage } from '@pletyvo/core/useNotificationPage'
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
  const { tab, choose, loaded, retry, loadMore, items, error, canMark, markAll, dismiss, changed } = useNotificationPage()
  const list = loaded.status === 'ready' ? loaded.data : null

  return (
    <main className={page.stack}>
      <div className={styles.head}>
        <h1 className={styles.title}>{t('notifications.title')}</h1>
        {tab === 'all' && (
          <Button
            size="sm"
            variant="secondary"
            disabled={!canMark}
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
          onChange={choose}
          options={NOTIFICATION_TABS.map((value) => ({ value, label: t(`notifications.tabs.${value}`) }))}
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
          onRetry={retry}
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
                onChange={changed}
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
