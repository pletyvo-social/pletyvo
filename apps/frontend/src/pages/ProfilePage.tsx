import { useId, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { buttonClassName } from '../components/buttonClassName'
import { Composer } from '../components/Composer'
import { PostCard } from '../components/PostCard'
import { ACCENT_TOKEN, initialOf, nameOf, useMyProfile } from '../lib/myProfile'
import { ME_ID, type Post, users, wallPosts } from '../mocks/data'
import page from './Page.module.css'
import styles from './ProfilePage.module.css'

const WALL_TOTAL = 214

export function ProfilePage() {
  const { t, i18n } = useTranslation()
  const { userId = ME_ID } = useParams()
  const mockUser = users[userId]
  const isMe = userId === ME_ID
  const visId = useId()
  const { profile: mine } = useMyProfile()
  const [posts, setPosts] = useState<Post[]>(() =>
    wallPosts.filter((p) => p.target?.kind === 'wall' && p.target.userId === userId),
  )

  if (!mockUser) {
    return (
      <Card>
        <p>{t('profile.notFound')}</p>
      </Card>
    )
  }

  // Only the signed-in user's profile is editable for now; others come from the mocks.
  const user = isMe
    ? {
        ...mockUser,
        name: nameOf(mine),
        handle: mine.handle,
        initial: initialOf(nameOf(mine)),
        bio: mine.summary,
        city: mine.location,
      }
    : mockUser
  const cover = isMe ? ACCENT_TOKEN[mine.accent] : 'header'
  const pattern = isMe ? mine.coverPattern : 'weave'
  const canWrite = !isMe || mine.wallPolicy !== 'nobody_else'
  const birthday =
    isMe && mine.birthDate
      ? new Date(`${mine.birthDate}T00:00:00Z`).toLocaleDateString(i18n.resolvedLanguage, {
          day: 'numeric',
          month: 'long',
          timeZone: 'UTC',
        })
      : undefined

  function publish(text: string) {
    setPosts((prev) => [
      {
        id: crypto.randomUUID(),
        author: { kind: 'user', userId: ME_ID },
        target: { kind: 'wall', userId },
        createdAt: new Date().toISOString(),
        text,
        likes: 0,
        comments: 0,
      },
      ...prev,
    ])
  }

  const wallCount = isMe ? WALL_TOTAL + posts.length - wallPosts.length : posts.length

  return (
    <main className={page.stack}>
      <Card padded={false} className={styles.hero}>
        <div
          className={styles.cover}
          data-pattern={isMe && mine.coverUrl ? 'none' : pattern}
          style={{ backgroundColor: `var(--color-${cover})` }}
        >
          {isMe && mine.coverUrl && <img src={mine.coverUrl} alt="" className={styles.coverImage} />}
        </div>
        <div className={styles.identity}>
          <Avatar
            initial={user.initial}
            color={user.avatarColor}
            src={isMe ? mine.avatarUrl : undefined}
            size={128}
            ring
            className={styles.avatar}
          />
          <div className={styles.names}>
            <h1 className={styles.name}>{user.name}</h1>
            <div className={styles.handle}>{user.handle}</div>
            {user.bio && <p className={styles.bio}>{user.bio}</p>}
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
        </div>
        {user.stats && (
          <div className={styles.stats}>
            <Stat value={user.stats.friends} label={t('profile.friends', { count: user.stats.friends })} />
            <Stat value={user.stats.groups} label={t('profile.groups', { count: user.stats.groups })} />
            <Stat value={user.stats.photos} label={t('profile.photos', { count: user.stats.photos })} />
            {user.city && <div>{t('profile.city', { city: user.city })}</div>}
            {birthday && <div>{t('profile.birthday', { date: birthday })}</div>}
            {isMe &&
              mine.links.map((link) => (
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
        )}
      </Card>

      <Card>
        <CardTitle count={t('profile.wallCount', { count: wallCount })}>{t('profile.wall')}</CardTitle>
        {canWrite ? (
          <Composer
            label={t('profile.writeOnWall')}
            placeholder={t('profile.wallPlaceholder')}
            onSubmit={publish}
            tools={
              <>
                <Button variant="secondary" size="sm">
                  {t('profile.photo')}
                </Button>
                <Button variant="secondary" size="sm">
                  {t('profile.poll')}
                </Button>
                <label htmlFor={visId} className={styles.visLabel}>
                  {t('visibility.label')}
                </label>
                <select id={visId} className={styles.select} defaultValue="friends">
                  <option value="friends">{t('visibility.friends')}</option>
                  <option value="all">{t('visibility.all')}</option>
                  <option value="onlyMe">{t('visibility.onlyMe')}</option>
                </select>
              </>
            }
          />
        ) : (
          <p className={page.mutedText}>{t('profile.wallClosed')}</p>
        )}
      </Card>

      {posts.map((post) => (
        <PostCard key={post.id} post={post} wallOwnerId={userId} />
      ))}
    </main>
  )
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div>
      <b className={styles.statValue}>{value}</b> {label}
    </div>
  )
}
