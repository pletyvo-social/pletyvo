import { errorText } from '@pletyvo/api-client/api'
import { useResource } from '@pletyvo/core/useResource'
import type { GroupView } from '@pletyvo/types'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, useParams } from 'react-router'
import { Card } from '../components/Card'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { leaving } from '../components/leaving'
import { GroupForm } from './CreateGroupPage'
import { GroupSettingsMembers } from './GroupSettingsMembers'
import page from './Page.module.css'
import styles from './GroupSettingsPage.module.css'

export type SettingsTab = 'group' | 'members'

/**
 * `/g/:slug/settings` and `/g/:slug/settings/members`: the group's form, for
 * its admins and owners, and its members, to kick or ban, for its
 * moderators and up. A moderator below admin has the Members tab alone.
 */
export function GroupSettingsPage({ tab = 'group' }: { tab?: SettingsTab }) {
  const { t } = useTranslation()
  const { slug = '' } = useParams()
  const group = useResource<GroupView>(`/groups/${encodeURIComponent(slug)}`)
  const { loaded } = group
  if (loaded.status !== 'ready') {
    return (
      <LoadState
        failed={loaded.status === 'failed'}
        message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
        onRetry={group.retry}
      />
    )
  }
  const view = loaded.data
  const { edit, moderate } = view.permissions
  if (!edit && !moderate) {
    return (
      <Card>
        <p>{t('groupSettings.notAllowed')}</p>
        <Link to={`/g/${slug}`}>{view.name}</Link>
      </Card>
    )
  }
  if (tab === 'group' && !edit) return <Navigate to={`/g/${slug}/settings/members`} replace />

  // While the form saves, no tab leaves it: the save would take the page back to the group.
  const tabs = (busy: boolean) => (
    <nav aria-label={t('groupSettings.tabsLabel')} className={styles.tabs}>
      {edit && (
        <Link to={`/g/${slug}/settings`} className={styles.tab} aria-current={tab === 'group' ? 'page' : undefined}>
          {t('groupSettings.tabs.group')}
        </Link>
      )}
      <Link
        to={`/g/${slug}/settings/members`}
        className={styles.tab}
        aria-current={tab === 'members' ? 'page' : undefined}
        {...leaving(busy)}
      >
        {t('groupSettings.tabs.members')}
      </Link>
    </nav>
  )

  if (tab === 'group') return <GroupForm group={view} tabs={tabs} />
  return (
    <main className={page.stack}>
      <div className={styles.heading}>
        <Link to={`/g/${slug}`} className={styles.back}>
          <Icon name="chevronLeft" size={16} />
          {view.name}
        </Link>
        <h1 className={styles.title}>{t('groupSettings.title')}</h1>
      </div>
      {tabs(false)}
      <GroupSettingsMembers group={view} />
    </main>
  )
}
