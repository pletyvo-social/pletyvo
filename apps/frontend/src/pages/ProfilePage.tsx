import { useId, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { useParams } from 'react-router'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { Composer } from '../components/Composer'
import { PostCard } from '../components/PostCard'
import { ME_ID, type Post, users, wallPosts } from '../mocks/data'
import page from './Page.module.css'
import styles from './ProfilePage.module.css'

/** Cover colours are theme tokens, so a custom palette changes them too. */
const COVER_COLORS = [
  { token: 'header', nameKey: 'sand' },
  { token: 'header-control', nameKey: 'oak' },
  { token: 'neutral', nameKey: 'greyWood' },
  { token: 'badge', nameKey: 'beige' },
] as const

const PATTERNS = ['weave', 'stripes', 'none'] as const
type Pattern = (typeof PATTERNS)[number]

const WALL_TOTAL = 214

export function ProfilePage() {
  const { t } = useTranslation()
  const { userId = ME_ID } = useParams()
  const user = users[userId]
  const isMe = userId === ME_ID
  const ids = { vis: useId(), pattern: useId() }

  const [cover, setCover] = useState<(typeof COVER_COLORS)[number]['token']>('header')
  const [pattern, setPattern] = useState<Pattern>('weave')
  const [customizing, setCustomizing] = useState(isMe)
  const [posts, setPosts] = useState<Post[]>(() =>
    wallPosts.filter((p) => p.target?.kind === 'wall' && p.target.userId === userId),
  )

  if (!user) {
    return (
      <Card>
        <p>{t('profile.notFound')}</p>
      </Card>
    )
  }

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
        <div className={styles.cover} data-pattern={pattern} style={{ background: `var(--color-${cover})` }} />
        <div className={styles.identity}>
          <Avatar initial={user.initial} color={user.avatarColor} size={128} ring className={styles.avatar} />
          <div className={styles.names}>
            <h1 className={styles.name}>{user.name}</h1>
            <div className={styles.handle}>{user.handle}</div>
            {user.bio && <p className={styles.bio}>{user.bio}</p>}
          </div>
          {isMe && (
            <div className={styles.actions}>
              <Button
                variant="secondary"
                aria-expanded={customizing}
                aria-controls="profile-customize"
                onClick={() => setCustomizing((v) => !v)}
              >
                {t('profile.customize')}
              </Button>
              <Button>{t('profile.edit')}</Button>
            </div>
          )}
        </div>
        {user.stats && (
          <div className={styles.stats}>
            <Stat value={user.stats.friends} label={t('profile.friends', { count: user.stats.friends })} />
            <Stat value={user.stats.groups} label={t('profile.groups', { count: user.stats.groups })} />
            <Stat value={user.stats.photos} label={t('profile.photos', { count: user.stats.photos })} />
            {user.city && <div>{t('profile.city', { city: user.city })}</div>}
            {isMe && (
              <div>
                <Trans i18nKey="profile.visibleTo" values={{ who: t('profile.visibleFriends') }} components={{ b: <b /> }} />
              </div>
            )}
          </div>
        )}
      </Card>

      {isMe && customizing && (
        <Card id="profile-customize">
          <CardTitle>{t('profile.customizeTitle')}</CardTitle>
          <div className={styles.customizeRow}>
            <fieldset className={styles.fieldset}>
              <legend className={styles.legend}>{t('profile.coverColor')}</legend>
              <div className={styles.swatches}>
                {COVER_COLORS.map((c) => (
                  <button
                    key={c.token}
                    type="button"
                    className={styles.swatch}
                    style={{ background: `var(--color-${c.token})` }}
                    aria-label={t(`colors.${c.nameKey}`)}
                    aria-pressed={cover === c.token}
                    onClick={() => setCover(c.token)}
                  />
                ))}
              </div>
            </fieldset>
            <div className={styles.patternField}>
              <label htmlFor={ids.pattern} className={styles.legend}>
                {t('profile.pattern')}
              </label>
              <select
                id={ids.pattern}
                className={styles.select}
                value={pattern}
                onChange={(e) => setPattern(e.target.value as Pattern)}
              >
                {PATTERNS.map((p) => (
                  <option key={p} value={p}>
                    {t(`profile.patterns.${p}`)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </Card>
      )}

      <Card>
        <CardTitle count={t('profile.wallCount', { count: wallCount })}>{t('profile.wall')}</CardTitle>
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
              <label htmlFor={ids.vis} className={styles.visLabel}>
                {t('visibility.label')}
              </label>
              <select id={ids.vis} className={styles.select} defaultValue="friends">
                <option value="friends">{t('visibility.friends')}</option>
                <option value="all">{t('visibility.all')}</option>
                <option value="onlyMe">{t('visibility.onlyMe')}</option>
              </select>
            </>
          }
        />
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
