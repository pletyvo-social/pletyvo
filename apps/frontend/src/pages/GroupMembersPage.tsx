import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router'
import { ActorLink } from '../components/ActorLink'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { VerifiedBadge } from '../components/VerifiedBadge'
import { api, ApiError, errorText } from '../lib/api'
import { initialOf } from '../lib/myProfile'
import { useResource } from '../lib/useResource'
import { actorName, avatarColorOf, serverOf, type GroupView, type MemberView, type Page } from '../lib/views'
import page from './Page.module.css'
import styles from './GroupMembersPage.module.css'

const PAGE_SIZE = 50

function uniqueByActor(members: MemberView[]): MemberView[] {
  const seen = new Set<string>()
  return members.filter((m) => !seen.has(m.actor.id) && !!seen.add(m.actor.id))
}

/** Everyone in a group, in the order they joined. */
export function GroupMembersPage() {
  const { t, i18n } = useTranslation()
  const { slug = '' } = useParams()
  const path = encodeURIComponent(slug)
  const group = useResource<GroupView>(`/groups/${path}`)
  const first = useResource<Page<MemberView>>(`/groups/${path}/members?status=active&limit=${PAGE_SIZE}`)
  const [more, setMore] = useState<{ items: MemberView[]; cursor: string | null } | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState('')

  const name = group.loaded.status === 'ready' ? group.loaded.data.name : slug
  const { loaded } = first
  // A member who left and rejoined between pages comes back on a later page:
  // keep the first row.
  const items = loaded.status === 'ready' ? uniqueByActor([...loaded.data.items, ...(more?.items ?? [])]) : []
  const cursor = more ? more.cursor : loaded.status === 'ready' ? loaded.data.nextCursor : null

  async function loadMore() {
    if (!cursor || loadingMore) return
    setLoadingMore(true)
    setMoreError('')
    try {
      const next = await api<Page<MemberView>>(
        `/groups/${path}/members?status=active&limit=${PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}`,
      )
      setMore((m) => ({ items: [...(m?.items ?? []), ...next.items], cursor: next.nextCursor }))
    } catch (failure) {
      setMoreError(errorText(failure))
    } finally {
      setLoadingMore(false)
    }
  }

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
          onRetry={first.retry}
        />
      ) : (
        <Card padded={false}>
          <ul className={styles.list}>
            {items.map((m) => (
              <li key={m.actor.id} className={styles.row}>
                <ActorLink actor={m.actor} className={styles.avatarLink} title={actorName(m.actor)}>
                  <Avatar
                    initial={initialOf(actorName(m.actor))}
                    color={avatarColorOf(m.actor.handle ?? m.actor.id)}
                    src={m.actor.avatar?.smallUrl}
                    banned={m.actor.banned}
                    size={44}
                  />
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
      {moreError && (
        <p role="alert" className={styles.error}>
          {moreError}
        </p>
      )}
      {loaded.status === 'ready' && cursor && (
        <Button variant="secondary" className={styles.more} disabled={loadingMore} onClick={() => void loadMore()}>
          {t('groupList.more')}
        </Button>
      )}
    </main>
  )
}
