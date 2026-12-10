import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { initialOf, useMyProfile } from '../lib/myProfile'
import { ME_ID, type Post, resolveAuthor, serverOf, users } from '../mocks/data'
import { useFormatRelative } from '../lib/time'
import { Avatar } from './Avatar'
import { Card } from './Card'
import { Icon } from './Icon'
import styles from './PostCard.module.css'

type Props = {
  post: Post
  /** Show "wrote on the wall" when the author is not the wall owner. */
  wallOwnerId?: string
  showServer?: boolean
  showHandle?: boolean
}

export function PostCard({ post, wallOwnerId, showServer = false, showHandle = true }: Props) {
  const { t } = useTranslation()
  const formatTime = useFormatRelative()
  const { profile: mine } = useMyProfile()
  const resolved = resolveAuthor(post)
  // The signed-in user's own posts follow their edited name and picture.
  const isMine = post.author.kind === 'user' && post.author.userId === ME_ID
  const author = isMine
    ? { ...resolved, name: mine.displayName, initial: initialOf(mine.displayName), src: mine.avatarUrl }
    : { ...resolved, src: undefined }
  const [liked, setLiked] = useState(post.liked ?? false)
  const likes = post.likes + (liked ? 1 : 0)

  let note: string | undefined
  if (post.author.kind === 'group') note = t('post.group')
  else if (post.role) note = t(`group.roles.${post.role}`)
  else if (wallOwnerId && post.author.kind === 'user' && post.author.userId !== wallOwnerId)
    note = t('post.wroteOnWall', { context: author.gender })

  const server = serverOf(author.handle)
  const comment = post.firstComment
  const commenter = comment && users[comment.userId]

  return (
    <Card as="article" className={styles.post}>
      <header className={styles.head}>
        <Avatar initial={author.initial} color={author.avatarColor} src={author.src} shape={author.shape} />
        <div className={styles.meta}>
          <div className={styles.byline}>
            {author.href ? (
              <Link to={author.href} className={styles.author}>
                {author.name}
              </Link>
            ) : (
              <span className={styles.author}>{author.name}</span>
            )}
            {note && <span className={styles.note}> {note}</span>}
          </div>
          <div className={styles.sub}>
            {showHandle && author.handle && <>{author.handle} · </>}
            <time dateTime={post.createdAt}>{formatTime(post.createdAt)}</time>
          </div>
        </div>
        {showServer && server && <span className={styles.server}>{server}</span>}
      </header>

      <p className={styles.text}>{post.text}</p>

      {post.picture && (
        <div className={styles.picture} role="img" aria-label={t('post.picture', { description: post.picture })}>
          {t('post.picture', { description: post.picture })}
        </div>
      )}

      <footer className={styles.actions}>
        <button
          type="button"
          className={[styles.action, styles.like].join(' ')}
          aria-pressed={liked}
          aria-label={`${t('post.like')}, ${t('post.likes', { count: likes })}`}
          onClick={() => setLiked((v) => !v)}
        >
          <Icon name="heart" size={18} filled={liked} />
          {likes}
        </button>
        <button type="button" className={styles.action}>
          <Icon name="comment" size={18} />
          {t('post.comments', { count: post.comments })}
        </button>
        {post.author.kind !== 'persona' && (
          <button type="button" className={styles.action}>
            <Icon name="share" size={18} />
            {t('post.share')}
          </button>
        )}
      </footer>

      {comment && commenter && (
        <div className={styles.comment}>
          <Link to={`/u/${commenter.id}`} className={styles.author}>
            {commenter.name}
          </Link>{' '}
          {comment.text}
        </div>
      )}
    </Card>
  )
}
