import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { initialOf, nameOf, useMyProfile } from '../lib/myProfile'
import { deleteRight, placeOf } from '../lib/posts'
import { ME_ID, type Post, type PostImage, resolveAuthor, serverOf, users } from '../mocks/data'
import { useFormatRelative } from '../lib/time'
import { Avatar } from './Avatar'
import { Card } from './Card'
import { ConfirmDialog } from './ConfirmDialog'
import { Icon } from './Icon'
import { PostMenu, type PostMenuItem } from './PostMenu'
import styles from './PostCard.module.css'

type Props = {
  post: Post
  /** Show "wrote on the wall" when the author is not the wall owner. */
  wallOwnerId?: string
  showServer?: boolean
  showHandle?: boolean
  /** Called once the user confirmed deleting the post. */
  onDelete?: (post: Post) => void
}

export function PostCard({ post, wallOwnerId, showServer = false, showHandle = true, onDelete }: Props) {
  const { t } = useTranslation()
  const formatTime = useFormatRelative()
  const { profile: mine } = useMyProfile()
  const resolved = resolveAuthor(post)
  // The signed-in user's own posts follow their edited name and picture.
  const isMine = post.author.kind === 'user' && post.author.userId === ME_ID
  const author = isMine
    ? { ...resolved, name: nameOf(mine), initial: initialOf(nameOf(mine)), src: mine.avatarUrl }
    : { ...resolved, src: undefined }
  const [liked, setLiked] = useState(post.liked ?? false)
  const likes = post.likes + (liked ? 1 : 0)
  const [confirming, setConfirming] = useState(false)
  const right = onDelete ? deleteRight(post) : null
  const place = placeOf(post)

  let note: string | undefined
  if (post.author.kind === 'group') note = t('post.group')
  else if (post.role) note = t(`group.roles.${post.role}`)
  else if (wallOwnerId && post.author.kind === 'user' && post.author.userId !== wallOwnerId)
    note = t('post.wroteOnWall', { context: author.gender })

  // Outside the wall's own page, say whose wall someone else's post is on.
  const target = post.target
  const wallOwner =
    !wallOwnerId && target?.kind === 'wall' && post.author.kind === 'user' && target.userId !== post.author.userId
      ? users[target.userId]
      : undefined
  const wallOwnerName = wallOwner && (wallOwner.id === ME_ID ? nameOf(mine) : wallOwner.name)

  const audience =
    post.visibility === 'followers'
      ? t(place === 'group' ? 'post.audience.members' : 'post.audience.private')
      : post.visibility === 'wall_only'
        ? t(place === 'group' ? 'post.audience.groupOnly' : 'post.audience.wallOnly')
        : undefined

  const menu: PostMenuItem[] = right
    ? [{ id: 'delete', label: t('post.delete.action'), icon: 'trash', onSelect: () => setConfirming(true) }]
    : []

  const server = serverOf(author.handle)
  const comment = post.firstComment
  const commenter = comment && users[comment.userId]

  return (
    <Card as="article" className={styles.post} data-post-id={post.id} tabIndex={-1}>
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
            {wallOwner && (
              <>
                <span className={styles.arrow} aria-hidden="true">
                  {' '}
                  ▸{' '}
                </span>
                <span className="visually-hidden"> {t('post.onWallOf')} </span>
                <Link to={`/u/${wallOwner.id}`} className={styles.author}>
                  {wallOwnerName}
                </Link>
              </>
            )}
          </div>
          <div className={styles.sub}>
            {showHandle && author.handle && <>{author.handle} · </>}
            <time dateTime={post.createdAt}>{formatTime(post.createdAt)}</time>
            {audience && (
              <>
                {' · '}
                <span className={styles.audience}>
                  {post.visibility === 'followers' && <Icon name="lock" size={12} />}
                  {audience}
                </span>
              </>
            )}
          </div>
        </div>
        {showServer && server && <span className={styles.server}>{server}</span>}
        {menu.length > 0 && <PostMenu items={menu} />}
      </header>

      <p className={styles.text}>{post.text}</p>

      {post.media && post.media.length > 0 && <Gallery media={post.media} />}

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

      {right && (
        <ConfirmDialog
          open={confirming}
          title={t(`post.delete.title.${right}`)}
          confirmLabel={t('post.delete.confirm')}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false)
            onDelete?.(post)
          }}
        >
          <p>{t(`post.delete.body.${right}`, { name: author.name, context: author.gender })}</p>
          {right === 'author' && (post.visibility ?? 'public') === 'public' && (
            <p>{t('post.delete.federated')}</p>
          )}
        </ConfirmDialog>
      )}
    </Card>
  )
}

/** Up to four pictures in a grid; the last one says how many more there are. */
function Gallery({ media }: { media: PostImage[] }) {
  const { t } = useTranslation()
  const shown = media.slice(0, 4)
  const more = media.length - shown.length
  const single = media.length === 1 ? media[0] : undefined
  return (
    <div
      className={styles.gallery}
      data-count={shown.length}
      style={single ? { aspectRatio: `${single.width} / ${single.height}` } : undefined}
    >
      {shown.map((image, n) => (
        <a
          key={image.id}
          href={image.url}
          target="_blank"
          rel="noopener"
          className={styles.tile}
          aria-label={image.altText ? undefined : t('post.openImage', { n: n + 1, count: media.length })}
        >
          <img
            src={image.smallUrl}
            alt={image.altText ?? ''}
            width={image.width}
            height={image.height}
            loading="lazy"
            decoding="async"
          />
          {image.altText && <span className={styles.altBadge} aria-hidden="true">ALT</span>}
          {more > 0 && n === shown.length - 1 && (
            <span className={styles.more} aria-hidden="true">
              +{more}
            </span>
          )}
        </a>
      ))}
    </div>
  )
}
