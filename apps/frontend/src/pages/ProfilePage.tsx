import { Trans, useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router'
import { Avatar } from '../components/Avatar'
import { buttonClassName } from '../components/buttonClassName'
import { Card, CardTitle } from '../components/Card'
import { Composer } from '../components/Composer'
import { FriendButton } from '../components/FriendButton'
import { LoadState } from '../components/LoadState'
import { PhotoButton } from '../components/PhotoButton'
import type { PhotoAbout } from '../components/PhotoViewer'
import { PostStream } from '../components/PostStream'
import { VerifiedBadge } from '../components/VerifiedBadge'
import { ApiError, errorText } from '../lib/api'
import { ACCENT_TOKEN, initialOf, useMyProfile } from '../lib/myProfile'
import { publishPost } from '../lib/posts'
import { usePosts } from '../lib/usePosts'
import { useResource } from '../lib/useResource'
import { actorName, avatarColorOf, serverOf, type ProfileView } from '../lib/views'
import page from './Page.module.css'
import styles from './ProfilePage.module.css'

/** A person's page and wall: `/me`, or `/u/:username`. */
export function ProfilePage() {
  const { t, i18n } = useTranslation()
  const { username } = useParams()
  const wall = encodeURIComponent(username ?? 'me')
  const { profile: mine } = useMyProfile()
  const profile = useResource<ProfileView>(`/profiles/${wall}`)
  const posts = usePosts(`/walls/${wall}/posts`)
  const recount = (by: number) =>
    profile.update((p) => ({ ...p, counts: { ...p.counts, posts: p.counts.posts + by } }))

  const { loaded } = profile
  if (loaded.status === 'failed' && loaded.error instanceof ApiError && loaded.error.status === 404) {
    return (
      <Card>
        <p>{t('profile.notFound')}</p>
      </Card>
    )
  }
  if (loaded.status !== 'ready') {
    return (
      <LoadState
        failed={loaded.status === 'failed'}
        message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
        onRetry={profile.retry}
      />
    )
  }

  const view = loaded.data
  const isMe = view.isOwner
  const name = actorName(view)
  const { accent, coverPattern, avatar, cover } = view.appearance
  const about: PhotoAbout = {
    name,
    detail: view.handle,
    avatar: { initial: initialOf(name), color: avatarColorOf(view.handle), src: avatar?.smallUrl },
  }
  const birthday = view.birthDate
    ? new Date(`${view.birthDate}T00:00:00Z`).toLocaleDateString(i18n.resolvedLanguage, {
        day: 'numeric',
        month: 'long',
        timeZone: 'UTC',
      })
    : undefined

  return (
    <main className={page.stack}>
      <Card padded={false} className={styles.hero}>
        <div
          className={styles.cover}
          data-pattern={cover ? 'none' : coverPattern}
          style={{ backgroundColor: `var(--color-${ACCENT_TOKEN[accent]})` }}
        >
          {cover && (
            <PhotoButton
              image={cover}
              label={t('photo.openCover')}
              about={about}
              className={styles.coverButton}
              insetFocus
            >
              <img src={cover.url} alt="" className={styles.coverImage} />
            </PhotoButton>
          )}
        </div>
        <div className={styles.identity}>
          <PhotoButton image={avatar} label={t('photo.openAvatar', { name })} about={about} className={styles.avatarSpot}>
            <Avatar
              initial={initialOf(name)}
              color={avatarColorOf(view.handle)}
              src={avatar?.url}
              size={128}
              ring
              className={styles.avatar}
            />
          </PhotoButton>
          <div className={styles.names}>
            <h1 className={styles.name}>
              {name}
              {view.verified && <VerifiedBadge server={serverOf(view.handle)} />}
            </h1>
            <div className={styles.handle}>{view.handle}</div>
            {view.summary && <p className={styles.bio}>{view.summary}</p>}
          </div>
          {isMe && (
            <div className={styles.actions}>
              <Link to="/me/edit#appearance" className={buttonClassName('secondary')}>
                {t('profile.customize')}
              </Link>
              <Link to="/me/edit" className={buttonClassName('primary')}>
                {t('profile.edit')}
              </Link>
            </div>
          )}
          {!isMe && view.friendship && (
            <div className={styles.actions}>
              <FriendButton
                handle={view.handle}
                name={name}
                friendship={view.friendship}
                onChange={(friendship) => profile.update((p) => ({ ...p, friendship }))}
              />
            </div>
          )}
        </div>
        <div className={styles.stats}>
          <div>
            <b className={styles.statValue}>{view.counts.groups}</b> {t('profile.groups', { count: view.counts.groups })}
          </div>
          {view.location && <div>{t('profile.city', { city: view.location })}</div>}
          {birthday && <div>{t('profile.birthday', { date: birthday })}</div>}
          {view.links.map((link) => (
            <a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer nofollow ugc" className={styles.link}>
              {link.label}
            </a>
          ))}
          {isMe && (
            <div>
              <Trans
                i18nKey="profile.visibleTo"
                values={{ who: t(`profile.visibleWho.${mine.profileVisibility}`) }}
                components={{ b: <b /> }}
              />
            </div>
          )}
        </div>
      </Card>

      <Card>
        <CardTitle count={t('profile.wallCount', { count: view.counts.posts })}>{t('profile.wall')}</CardTitle>
        {view.permissions.post ? (
          <Composer
            label={t('profile.writeOnWall')}
            placeholder={isMe ? t('profile.wallPlaceholder') : t('profile.otherWallPlaceholder')}
            place={isMe ? 'ownWall' : 'otherWall'}
            hint={isMe ? undefined : t('composer.hint.otherWall')}
            onSubmit={async (draft) => {
              posts.add(await publishPost(username ?? 'me', draft))
              recount(1)
            }}
          />
        ) : (
          <p className={page.mutedText}>{isMe ? t('profile.wallClosed') : t('profile.otherWallClosed')}</p>
        )}
      </Card>

      <PostStream stream={posts} empty={t('post.empty')} wallHandle={view.handle} onDeleted={() => recount(-1)} />
    </main>
  )
}
