import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router'
import { Card } from '../components/Card'
import { LoadState } from '../components/LoadState'
import { errorText } from '../lib/api'
import { useResource } from '../lib/useResource'
import type { GroupView } from '../lib/views'
import { GroupForm } from './CreateGroupPage'

/** `/g/:slug/settings`: the group's form, for its admins and owners. */
export function GroupSettingsPage() {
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
  if (!loaded.data.permissions.edit) {
    return (
      <Card>
        <p>{t('groupSettings.notAllowed')}</p>
        <Link to={`/g/${slug}`}>{loaded.data.name}</Link>
      </Card>
    )
  }
  return <GroupForm group={loaded.data} />
}
