import { ApiError, errorText } from '@pletyvo/api-client/api'
import { cancelPendingPost, refreshPendingPosts, usePendingPosts } from '@pletyvo/core/pendingPosts'
import { actorName } from '@pletyvo/core/views'
import type { PendingPost } from '@pletyvo/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActorAvatar } from './ActorAvatar'
import { Button } from './Button'
import { Card } from './Card'
import styles from './PendingPosts.module.css'

/**
 * The user's own posts still being processed, above a wall's or the feed's:
 * nobody else sees them. `walls`: the names of the wall shown, for its posts
 * alone. `onGone`: one was published (or failed), so read the posts again.
 */
export function PendingPosts({ walls, onGone }: { walls?: readonly string[]; onGone: () => void }) {
  const { t } = useTranslation()
  const posts = usePendingPosts(walls, onGone)
  return (
    <>
      {posts.map((post) => (
        <PendingCard key={post.id} post={post} />
      ))}
      <p role="status" className="visually-hidden">
        {posts.length > 0 && t('pending.explain')}
      </p>
    </>
  )
}

function PendingCard({ post }: { post: PendingPost }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function cancel() {
    setBusy(true)
    setError('')
    try {
      await cancelPendingPost(post.id)
    } catch (failure) {
      // Published or failed already: nothing is left to take back.
      if (failure instanceof ApiError && failure.status === 404) await refreshPendingPosts()
      else setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const files = [
    post.photos > 0 && t('pending.photos', { count: post.photos }),
    post.videos > 0 && t('pending.videos', { count: post.videos }),
  ]
    .filter(Boolean)
    .join(', ')
  return (
    <Card className={styles.card}>
      <div className={styles.head}>
        <ActorAvatar actor={post.author} size={40} />
        <div className={styles.meta}>
          <span className={styles.author}>{actorName(post.author)}</span>
          <span className={styles.files}>{files}</span>
        </div>
        <span className={styles.badge}>
          <span className={styles.spinner} aria-hidden="true" />
          {t('pending.label')}
        </span>
      </div>
      {post.text && <p className={styles.text}>{post.text}</p>}
      <div className={styles.foot}>
        <p className={styles.explain}>{t('pending.explain')}</p>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void cancel()}>
          {t('pending.cancel')}
        </Button>
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </Card>
  )
}
