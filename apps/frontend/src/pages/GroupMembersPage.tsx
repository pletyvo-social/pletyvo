import { ApiError, errorText } from '@pletyvo/api-client/api'
import { useListAt } from '@pletyvo/core/query/useList'
import { useResource } from '@pletyvo/core/useResource'
import { actorName, serverOf } from '@pletyvo/core/views'
import type { GroupView, MemberView } from '@pletyvo/types'
import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router'
import { ActorLink } from '../components/ActorLink'
import { ActorAvatar } from '../components/ActorAvatar'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { VerifiedBadge } from '../components/VerifiedBadge'
import page from './Page.module.css'
import styles from './GroupMembersPage.module.css'

const PAGE_SIZE = 50

/** Everyone in a group, in the order they joined. */
export function GroupMembersPage() {
  const { t, i18n } = useTranslation()
  const { slug = '' } = useParams()
  const path = encodeURIComponent(slug)
  const group = useResource<GroupView>(`/groups/${path}`)
  // By the person: one who left and joined again between the pages has another membership.
  const { loaded, restart, loadMore } = useListAt<MemberView>(
    `/groups/${path}/members?status=active&limit=${PAGE_SIZE}`,
    (member) => member.actor.id,
  )
  const members = loaded.status === 'ready' ? loaded.data : null

  const name = group.loaded.status === 'ready' ? group.loaded.data.name : slug
  const joinedOn = (iso: string) =>
    new Date(iso).toLocaleDateString(i18n.resolvedLanguage, { day: 'numeric', month: 'long', year: 'numeric' })

  return (
    <main className={page.stack}>
      <div className={styles.heading}>
        <Link to={`/g/${slug}`} className={styles.back}>
          <Icon name="chevronLeft" size={16} />
          {name}
        </Link>
        <h1 className={styles.title}>
          {t('groupMembers.title')}
          {group.loaded.status === 'ready' && <span className={styles.count}> · {group.loaded.data.counts.members}</span>}
        </h1>
      </div>
      {loaded.status === 'failed' && loaded.error instanceof ApiError && loaded.error.code === 'MEMBERS_HIDDEN' ? (
        <Card>
          <p className={page.mutedText}>{t('group.membersHidden')}</p>
        </Card>
      ) : loaded.status !== 'ready' ? (
        <LoadState
          failed={loaded.status === 'failed'}
          message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
          onRetry={restart}
        />
      ) : (
        <Card padded={false}>
          <ul className={styles.list}>
            {loaded.data.items.map((m) => (
              <li key={m.actor.id} className={styles.row}>
                <ActorLink actor={m.actor} className={styles.avatarLink} title={actorName(m.actor)}>
                  <ActorAvatar actor={m.actor} size={44} />
                </ActorLink>
                <div className={styles.info}>
                  <div className={styles.nameRow}>
                    <ActorLink actor={m.actor} className={styles.name}>
                      {actorName(m.actor)}
                    </ActorLink>
                    {m.actor.verified && <VerifiedBadge server={serverOf(m.actor.handle)} />}
                  </div>
                  <div className={styles.sub}>
                    {m.actor.handle}
                    {m.joinedAt && <> · {t('groupMembers.joined', { date: joinedOn(m.joinedAt) })}</>}
                  </div>
                </div>
                {m.role !== 'member' && <span className={styles.role}>{t(`groupList.role.${m.role}`)}</span>}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {members?.more === 'failed' && (
        <p role="alert" className={styles.error}>
          {errorText(members.moreError)}
        </p>
      )}
      {members?.cursor && (
        <Button variant="secondary" className={styles.more} disabled={members.more === 'loading'} onClick={loadMore}>
          {t('groupList.more')}
        </Button>
      )}
    </main>
  )
}
