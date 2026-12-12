import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Avatar } from '../components/Avatar'
import { buttonClassName } from '../components/buttonClassName'
import { Card } from '../components/Card'
import { LoadState } from '../components/LoadState'
import { errorText } from '../lib/api'
import { initialOf } from '../lib/myProfile'
import { useResource } from '../lib/useResource'
import { avatarColorOf, type GroupSummary, type Page } from '../lib/views'
import page from './Page.module.css'
import styles from './GroupsPage.module.css'

/** The groups the user is an active member of. */
export function GroupsPage() {
  const { t } = useTranslation()
  const groups = useResource<Page<GroupSummary>>('/groups/mine?limit=50')
  const { loaded } = groups
  return (
    <main className={page.stack}>
      <div className={styles.heading}>
        <h1 className={styles.title}>{t('group.listTitle')}</h1>
        <Link to="/groups/new" className={buttonClassName('primary')}>
          {t('group.create')}
        </Link>
      </div>
      {loaded.status !== 'ready' ? (
        <LoadState
          failed={loaded.status === 'failed'}
          message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
          onRetry={groups.retry}
        />
      ) : loaded.data.items.length === 0 ? (
        <Card className={styles.empty}>
          <p className={styles.emptyTitle}>{t('group.listEmpty')}</p>
          <p className={page.mutedText}>{t('group.listEmptyHint')}</p>
        </Card>
      ) : (
        loaded.data.items.map((g) => (
          <Card key={g.slug} as="article" className={styles.row}>
            <Avatar
              initial={initialOf(g.name)}
              color={avatarColorOf(g.handle)}
              src={g.avatar?.smallUrl}
              size={56}
              shape="square"
            />
            <div className={styles.info}>
              <Link to={`/g/${g.slug}`} className={styles.name}>
                {g.name}
              </Link>
              <div className={page.mutedText}>
                {g.handle} · {t('group.members', { count: g.counts.members })}
              </div>
              {g.description && <p>{g.description}</p>}
            </div>
          </Card>
        ))
      )}
    </main>
  )
}
