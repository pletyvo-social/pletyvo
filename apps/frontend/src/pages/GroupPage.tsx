import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router'
import { ActorLink } from '../components/ActorLink'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { buttonClassName } from '../components/buttonClassName'
import { Composer } from '../components/Composer'
import coverStyles from '../components/CoverPattern.module.css'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { Menu } from '../components/Menu'
import { PhotoButton } from '../components/PhotoButton'
import { PostStream } from '../components/PostStream'
import { VerifiedBadge } from '../components/VerifiedBadge'
import { api, ApiError, errorText } from '../lib/api'
import { ACCENT_TOKEN, initialOf } from '../lib/myProfile'
import { publishPost } from '../lib/posts'
import { usePosts } from '../lib/usePosts'
import { useResource } from '../lib/useResource'
import { actorName, avatarColorOf, serverOf, type GroupView, type MemberView, type Page } from '../lib/views'
import page from './Page.module.css'
import styles from './GroupPage.module.css'

/** How many members the aside shows. */
const MEMBERS_SHOWN = 12

export function GroupPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { slug = '' } = useParams()
  const path = encodeURIComponent(slug)
  const group = useResource<GroupView>(`/groups/${path}`)
  const members = useResource<Page<MemberView>>(`/groups/${path}/members?limit=50`)
  const posts = usePosts(`/walls/${path}/posts`)
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState('')
  const [leaving, setLeaving] = useState(false)
  const recount = (by: number) => group.update((g) => ({ ...g, counts: { ...g.counts, posts: g.counts.posts + by } }))

  const { loaded } = group
  if (loaded.status === 'failed' && loaded.error instanceof ApiError && loaded.error.status === 404) {
    return (
      <Card>
        <p>{t('group.notFound')}</p>
      </Card>
    )
  }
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
  const status = view.membership?.status
  const memberList = members.loaded.status === 'ready' ? members.loaded.data.items : []
  const moderators = memberList.filter((m) => m.role !== 'member').map((m) => m.actor)

  async function join() {
    setJoining(true)
    setJoinError('')
    try {
      await api(`/groups/${path}/join`, { method: 'POST' })
      // Membership decides the composer, the members list and which posts show: read them again.
      group.retry()
      members.retry()
      posts.retry()
    } catch (failure) {
      setJoinError(errorText(failure))
    } finally {
      setJoining(false)
    }
  }

  /**
   * Leaves the group, or takes back a request. `expect` is the membership the
   * user saw: a request approved meanwhile isn't left by "Cancel request".
   */
  async function leave(expect: 'active' | 'pending' | 'invited') {
    if (joining) return
    setLeaving(false)
    setJoining(true)
    setJoinError('')
    try {
      await api(`/groups/${path}/leave?expect=${expect}`, { method: 'POST' })
      group.retry()
      members.retry()
      posts.retry()
    } catch (failure) {
      setJoinError(errorText(failure))
      // The membership changed under the user: show the page as it is now. Any
      // other refusal (the last owner) changed nothing, so the page and any
      // unsent post stay as they are.
      const changed = failure instanceof ApiError && (failure.code === 'MEMBERSHIP_CHANGED' || failure.code === 'NOT_A_MEMBER')
      if (changed) {
        group.retry()
        members.retry()
        posts.retry()
      }
    } finally {
      setJoining(false)
    }
  }

  return (
    <div className={page.withAside}>
      <main className={page.stack}>
        <Card padded={false} className={styles.hero}>
          <div
            className={`${coverStyles.patterned} ${styles.cover}`}
            data-pattern={view.appearance.cover ? 'none' : view.appearance.coverPattern}
            style={{ backgroundColor: `var(--color-${ACCENT_TOKEN[view.appearance.accent]})` }}
          >
            {view.appearance.cover && (
              <PhotoButton image={view.appearance.cover} label={t('photo.openCover')} className={styles.coverButton} insetFocus>
                <img src={view.appearance.cover.url} alt="" className={styles.coverImage} />
              </PhotoButton>
            )}
          </div>
          <div className={styles.identity}>
            <PhotoButton
              image={view.appearance.avatar}
              label={t('photo.openAvatar', { name: view.name })}
              className={styles.avatarSpot}
            >
              <Avatar
                initial={initialOf(view.name)}
                color={avatarColorOf(view.handle)}
                src={view.appearance.avatar?.url}
                size={104}
                shape="square"
                ring
                className={styles.avatar}
              />
            </PhotoButton>
            <div className={styles.names}>
              <h1 className={styles.name}>{view.name}</h1>
              <div className={styles.sub}>
                {view.handle} · {t(`group.joinPolicy.${view.joinPolicy}`)} ·{' '}
                {t('group.members', { count: view.counts.members })}
              </div>
            </div>
            {status === 'active' || status === 'pending' ? (
              <div className={styles.join}>
                <Menu
                  label={t('group.membershipMenu')}
                  buttonClassName={buttonClassName('secondary')}
                  trigger={
                    <>
                      <Icon name={status === 'active' ? 'check' : 'clock'} size={18} />
                      {status === 'active' ? t('group.joined') : t('group.requested')}
                    </>
                  }
                  items={[
                    ...(view.permissions.edit
                      ? [
                          {
                            id: 'settings',
                            label: t('groupSettings.title'),
                            icon: 'settings' as const,
                            onSelect: () => void navigate(`/g/${slug}/settings`),
                          },
                        ]
                      : []),
                    status === 'active'
                      ? { id: 'leave', label: t('group.leave'), icon: 'signOut', onSelect: () => setLeaving(true) }
                      : { id: 'cancel', label: t('group.cancelRequest'), icon: 'close', onSelect: () => void leave('pending') },
                  ]}
                />
              </div>
            ) : status === 'invited' ? (
              <div className={`${styles.join} ${styles.joinPair}`}>
                <Button disabled={joining} onClick={() => void join()}>
                  {t('group.acceptInvitation')}
                </Button>
                <Button variant="secondary" disabled={joining} onClick={() => void leave('invited')}>
                  {t('group.declineInvitation')}
                </Button>
              </div>
            ) : status !== 'banned' && view.joinPolicy !== 'invite' ? (
              <Button className={styles.join} disabled={joining} onClick={() => void join()}>
                {view.joinPolicy === 'request' ? t('group.askToJoin') : t('group.join')}
              </Button>
            ) : null}
          </div>
          {view.description && <p className={styles.description}>{view.description}</p>}
          {view.topics.length > 0 && (
            <ul className={styles.topics} aria-label={t('group.topicsLabel')}>
              {view.topics.map((topic) => (
                <li key={topic}>{topic}</li>
              ))}
            </ul>
          )}
          <ConfirmDialog
            open={leaving}
            title={t('group.leaveTitle', { name: view.name })}
            confirmLabel={t('group.leaveConfirm')}
            onConfirm={() => void leave('active')}
            onCancel={() => setLeaving(false)}
          >
            <p>{view.joinPolicy === 'open' ? t('group.leaveBodyOpen') : t('group.leaveBodyClosed')}</p>
          </ConfirmDialog>
          {joinError && (
            <p role="alert" className={styles.joinError}>
              {joinError}
            </p>
          )}
        </Card>

        <Card>
          {view.permissions.post ? (
            <Composer
              label={t('group.newPost')}
              placeholder={t('group.placeholderMain')}
              place="group"
              hint={t('composer.hint.group')}
              onSubmit={async (draft) => {
                posts.add(await publishPost(slug, draft))
                recount(1)
              }}
            />
          ) : status !== 'active' && view.joinPolicy !== 'open' ? (
            <div className={styles.closed}>
              <Icon name="lock" size={22} />
              <div>
                <p className={styles.closedTitle}>{t('group.closedTitle')}</p>
                <p className={page.mutedText}>
                  {t(`group.state.${status ?? view.joinPolicy}`)} {t('group.closedPosts')}
                </p>
              </div>
            </div>
          ) : (
            <p className={page.mutedText}>
              {status === 'active' ? t('group.adminsPost') : t(`group.state.${status ?? 'open'}`)}
            </p>
          )}
        </Card>

        <PostStream
          stream={posts}
          empty={t('post.empty')}
          wallHandle={view.handle}
          showHandle={false}
          onDeleted={() => recount(-1)}
        />
      </main>

      <aside className={page.aside}>
        <Card>
          <CardTitle count={view.counts.members}>{t('group.membersTitle')}</CardTitle>
          <ul className={styles.members}>
            {memberList.slice(0, MEMBERS_SHOWN).map((m) => (
              <li key={m.actor.id}>
                <ActorLink actor={m.actor} title={actorName(m.actor)}>
                  <Avatar
                    initial={initialOf(actorName(m.actor))}
                    color={avatarColorOf(m.actor.handle ?? m.actor.id)}
                    src={m.actor.avatar?.smallUrl}
                    size={48}
                  />
                </ActorLink>
              </li>
            ))}
          </ul>
          <Link to={`/g/${slug}/members`} className={styles.small}>
            {t('group.allMembers')}
          </Link>
        </Card>
        <Card>
          <CardTitle>{t('group.about')}</CardTitle>
          <p className={page.mutedText}>
            <Trans i18nKey="group.groupServer" values={{ host: serverOf(view.handle) }} components={{ b: <b /> }} />
          </p>
          {moderators.length > 0 && (
            <p className={page.mutedText}>
              <Trans
                i18nKey="group.moderators"
                components={{
                  names: (
                    <>
                      {moderators.map((actor, n) => (
                        <span key={actor.id}>
                          {n > 0 && ', '}
                          {actorName(actor)}
                          {actor.verified && <VerifiedBadge server={serverOf(actor.handle)} />}
                        </span>
                      ))}
                    </>
                  ),
                }}
              />
            </p>
          )}
          <p className={page.mutedText}>
            {t('group.created', {
              date: new Date(view.createdAt).toLocaleDateString(i18n.resolvedLanguage, {
                day: 'numeric',
                month: 'long',
                year: 'numeric',
              }),
            })}
          </p>
        </Card>
        {view.rules && (
          <Card>
            <CardTitle>{t('group.rules')}</CardTitle>
            <p className={`${page.mutedText} ${styles.rules}`}>{view.rules}</p>
          </Card>
        )}
      </aside>
    </div>
  )
}
