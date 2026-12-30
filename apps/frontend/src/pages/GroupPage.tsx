import { api, ApiError, errorText } from '@pletyvo/api-client/api'
import { useGroupIdentities } from '@pletyvo/core/groupIdentities'
import { ACCENT_TOKEN, initialOf } from '@pletyvo/core/myProfile'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { asOf } from '@pletyvo/core/personas'
import { publishPost } from '@pletyvo/core/posts'
import { usePosts } from '@pletyvo/core/usePosts'
import { useResource } from '@pletyvo/core/useResource'
import { actorName, avatarColorOf, serverOf } from '@pletyvo/core/views'
import type { GroupView, MemberView, Page } from '@pletyvo/types'
import { PackList } from './StickersPage'
import { useState } from 'react'
import { IdentityProvider } from '../components/IdentityProvider'
import { PostAsPicker } from '../components/PostAsPicker'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { ActorLink } from '../components/ActorLink'
import { ActorAvatar } from '../components/ActorAvatar'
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
import { PendingPosts } from '../components/PendingPosts'
import { PostStream } from '../components/PostStream'
import { VerifiedBadge } from '../components/VerifiedBadge'
import page from './Page.module.css'
import styles from './GroupPage.module.css'

/** How many members the aside shows. */
const MEMBERS_SHOWN = 12

export function GroupPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { profile } = useMyProfile()
  const { slug = '' } = useParams()
  const { state } = useLocation()
  const path = encodeURIComponent(slug)
  const group = useResource<GroupView>(`/groups/${path}`)
  const members = useResource<Page<MemberView>>(`/groups/${path}/members?limit=50`)
  const posts = usePosts(`/walls/${path}/posts`, { pinnedFirst: true })
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState('')
  const [leaving, setLeaving] = useState(false)
  const [pinning, setPinning] = useState(false)
  const ids = useGroupIdentities(slug, group.loaded.status === 'ready' ? group.loaded.data : null)
  const recount = (by: number) => group.update((g) => ({ ...g, counts: { ...g.counts, posts: g.counts.posts + by } }))

  const { loaded } = group
  if (loaded.status === 'failed' && loaded.error instanceof ApiError && loaded.error.status === 404) {
    // A group of a server that takes no members of its groups from here
    // (other software): its own page, when the link that led here gave it.
    const server = slug.includes('@') ? serverOf(slug) : undefined
    const own = pageOn(server, state)
    return (
      <Card>
        <p>{t('group.notFound')}</p>
        {server && own && (
          <p>
            {t('group.elsewhere', { server })}{' '}
            <a href={own} target="_blank" rel="noopener noreferrer">
              {t('group.openElsewhere', { server })}
            </a>
          </p>
        )}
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
  // A group of another Pletyvo server: read and joined through this one.
  const elsewhere = serverOf(view.handle) !== serverOf(profile.handle)
  // Hidden from the viewer: only the count shows (signed out, the list isn't read either way).
  const membersHidden = view.membersHidden && !view.permissions.seeMembers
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
                    ...(view.permissions.edit || view.permissions.moderate
                      ? [
                          {
                            id: 'settings',
                            label: t('groupSettings.title'),
                            icon: 'settings' as const,
                            // A moderator below admin has the Members tab alone.
                            onSelect: () => void navigate(`/g/${slug}/settings${view.permissions.edit ? '' : '/members'}`),
                          },
                        ]
                      : []),
                    ...(status === 'active' && (!elsewhere || view.personasAllowed || ids.identities.some((i) => i.kind === 'persona'))
                      ? [
                          {
                            id: 'personas',
                            label: t('persona.manage'),
                            icon: 'friends' as const,
                            onSelect: () => void navigate(`/g/${slug}/personas`),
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
          {view.unreachable && (
            <p role="status" className={page.mutedText}>
              {t('group.unreachable', { server: serverOf(view.handle) })}
            </p>
          )}
        </Card>

            <Card>
              {ids.waiting ? (
                // Whom the user writes as here isn't known yet: nothing to write in until it is.
                <LoadState failed={ids.failed} onRetry={ids.retry} />
              ) : view.permissions.post ? (
                <Composer
                  warnSticker={ids.chosen.kind !== 'me'}
                  label={t('group.newPost')}
                  placeholder={
                    ids.chosen.kind === 'persona'
                      ? t('composer.placeholderPersona', { name: actorName(ids.chosen.actor) })
                      : ids.chosen.kind === 'group'
                        ? t('composer.placeholderGroup')
                        : t('group.placeholderMain')
                  }
                  place="group"
                  top={
                    (ids.identities.length > 1 || view.personasAllowed) && (
                      <PostAsPicker
                        identities={ids.identities}
                        value={ids.chosen}
                        onChange={ids.choose}
                        newPersonaHref={view.personasAllowed ? `/g/${slug}/personas` : undefined}
                      />
                    )
                  }
                  tools={
                    ids.chosen.kind === 'group' &&
                    view.permissions.moderate && (
                      <label className={styles.pin}>
                        <input type="checkbox" checked={pinning} onChange={(e) => setPinning(e.target.checked)} />
                        {t('composer.pinToTop')}
                      </label>
                    )
                  }
                  hint={
                    ids.chosen.kind === 'persona'
                      ? t(ids.chosen.ownerVisibleTo === 'members' ? 'composer.hint.personaMembers' : 'composer.hint.persona', {
                          name: actorName(ids.chosen.actor),
                        })
                      : ids.chosen.kind === 'group'
                        ? t(view.permissions.moderate ? 'composer.hint.asGroup' : 'composer.hint.asGroupMember')
                        : t('composer.hint.group')
                  }
                  submitLabel={ids.chosen.kind === 'group' ? t('composer.publishAsGroup') : undefined}
                  onSubmit={async (draft) => {
                    const pinned = ids.chosen.kind === 'group' && view.permissions.moderate && pinning
                    const made = await publishPost(slug, draft, { as: asOf(ids.chosen), pinned })
                    setPinning(false)
                    if (!made) return
                    recount(1)
                    // A pinned one leads the wall: read it again in its new order.
                    if (pinned) posts.retry()
                    else posts.add(made)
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
              ) : elsewhere && status === 'active' && view.postPolicy === 'members' ? (
                <p className={page.mutedText}>{t('group.writeElsewhere', { server: serverOf(view.handle) })}</p>
              ) : (
                <p className={page.mutedText}>
                  {status === 'active' ? t('group.adminsPost') : t(`group.state.${status ?? 'open'}`)}
                </p>
              )}
            </Card>

            <PendingPosts
              walls={[slug]}
              onGone={() => void posts.refresh().then((fresh) => recount(fresh.length))}
            />

            <IdentityProvider
              wallId={view.id}
              identities={ids.identities}
              chosen={ids.chosen}
              choose={ids.choose}
              waiting={ids.waiting}
            >
              <PostStream
                stream={posts}
                empty={t('post.empty')}
                wallHandle={view.handle}
                showHandle={false}
                onDeleted={() => recount(-1)}
                onPinChange={() => posts.retry()}
              />
            </IdentityProvider>
      </main>

      <aside className={page.aside}>
        {status === 'active' && !elsewhere && <PackList group={slug} aside manage={view.membership?.role !== 'member'} />}
        <Card>
          <CardTitle count={view.counts.members}>{t('group.membersTitle')}</CardTitle>
          {membersHidden ? (
            <p className={page.mutedText}>{t('group.membersHidden')}</p>
          ) : (
            <>
          <ul className={styles.members}>
            {memberList.slice(0, MEMBERS_SHOWN).map((m) => (
              <li key={m.actor.id}>
                <ActorLink actor={m.actor} title={actorName(m.actor)}>
                  <ActorAvatar actor={m.actor} size={48} />
                </ActorLink>
              </li>
            ))}
          </ul>
          <Link to={`/g/${slug}/members`} className={styles.small}>
            {t('group.allMembers')}
          </Link>
            </>
          )}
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

/**
 * The address of a group's own page that the link which led here passed on
 * (ActorLink), if it is on the group's server `server`.
 */
function pageOn(server: string | undefined, state: unknown): string | null {
  const url = (state as { url?: unknown } | null)?.url
  if (!server || typeof url !== 'string') return null
  try {
    const page = new URL(url)
    return (page.protocol === 'https:' || page.protocol === 'http:') && page.host === server ? page.href : null
  } catch {
    return null
  }
}
