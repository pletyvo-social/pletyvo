import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { initialOf, useMyProfile } from '../lib/myProfile'
import { cleanPostHtml, postPlainText } from '../lib/postHtml'
import { deleteRight, placeOf, type Post } from '../lib/posts'
import { useFormatRelative } from '../lib/time'
import { actorName, avatarColorOf, serverOf, type Image } from '../lib/views'
import { ActorLink } from './ActorLink'
import { Avatar } from './Avatar'
import { Card } from './Card'
import { Comments } from './Comments'
import { ConfirmDialog } from './ConfirmDialog'
import { Icon } from './Icon'
import { Menu, type MenuItem } from './Menu'
import { type PhotoAbout, PhotoViewer, type PhotoViewing } from './PhotoViewer'
import { VerifiedBadge } from './VerifiedBadge'
import styles from './PostCard.module.css'

type Props = {
  post: Post
  /** The handle of the wall the list shows: its posts don't repeat whose wall they're on. */
  wallHandle?: string
  showServer?: boolean
  showHandle?: boolean
  /** Called once the user confirmed deleting the post. */
  onDelete?: (post: Post) => void
}

export function PostCard({ post, wallHandle, showServer = false, showHandle = true, onDelete }: Props) {
  const { t } = useTranslation()
  const formatTime = useFormatRelative()
  const { profile: mine } = useMyProfile()
  const author = post.author
  const name = actorName(author)
  const html = useMemo(() => cleanPostHtml(post.content), [post.content])
  // Likes aren't on the server yet: the button only answers in this tab.
  const [liked, setLiked] = useState(false)
  const likes = liked ? 1 : 0
  const [confirming, setConfirming] = useState(false)
  const [commentsOpen, setCommentsOpen] = useState(false)
  // Once opened, the list stays mounted when collapsed, so a draft isn't lost.
  const [commentsShown, setCommentsShown] = useState(false)
  const [comments, setComments] = useState(post.comments)
  const commentsId = useId()
  const right = onDelete ? deleteRight(post, mine.handle) : null
  const place = placeOf(post)

  const onOtherWall = post.wall.id !== author.id
  // On the wall's own page: "wrote on the wall"; elsewhere: "Author ▸ Wall".
  const onShownWall = wallHandle !== undefined && post.wall.handle === wallHandle
  const note = onOtherWall && onShownWall && post.wall.type === 'person' ? t('post.wroteOnWall') : undefined
  const shownWall = onOtherWall && !onShownWall ? post.wall : undefined

  const audience =
    post.visibility === 'followers'
      ? t(place === 'group' ? 'post.audience.members' : 'post.audience.private')
      : post.visibility === 'wall_only'
        ? t(place === 'group' ? 'post.audience.groupOnly' : 'post.audience.wallOnly')
        : undefined

  const menu: MenuItem[] = right
    ? [{ id: 'delete', label: t('post.delete.action'), icon: 'trash', onSelect: () => setConfirming(true) }]
    : []

  const server = serverOf(author.handle)

  return (
    <Card as="article" className={styles.post} data-post-id={post.id} tabIndex={-1}>
      <header className={styles.head}>
        <Avatar
          initial={initialOf(name)}
          color={avatarColorOf(author.handle ?? author.id)}
          src={author.avatar?.smallUrl}
          shape={author.type === 'group' ? 'square' : 'round'}
        />
        <div className={styles.meta}>
          <div className={styles.byline}>
            <ActorLink actor={author} className={styles.author}>
              {name}
            </ActorLink>
            {author.verified && <VerifiedBadge server={serverOf(author.handle)} />}
            {note && <span className={styles.note}> {note}</span>}
            {shownWall && (
              <>
                <span className={styles.arrow} aria-hidden="true">
                  {' '}
                  ▸{' '}
                </span>
                <span className="visually-hidden"> {t(shownWall.type === 'group' ? 'post.inGroup' : 'post.onWallOf')} </span>
                <ActorLink actor={shownWall} className={styles.author}>
                  {actorName(shownWall)}
                </ActorLink>
                {shownWall.verified && <VerifiedBadge server={serverOf(shownWall.handle)} />}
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
        {menu.length > 0 && <Menu items={menu} label={t('post.menu')} />}
      </header>

      {/* The server's HTML from escaped plain text, cleaned again: <p>, <br> and http(s) links only. */}
      <div className={styles.text} dangerouslySetInnerHTML={{ __html: html }} />

      {post.media.length > 0 && (
        <Gallery
          media={post.media}
          about={() => ({
            name,
            detail: [shownWall && actorName(shownWall), formatTime(post.createdAt)].filter(Boolean).join(' · '),
            avatar: {
              initial: initialOf(name),
              color: avatarColorOf(author.handle ?? author.id),
              src: author.avatar?.smallUrl,
            },
            caption: postPlainText(post.content) || undefined,
          })}
        />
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
        <button
          type="button"
          className={styles.action}
          aria-expanded={commentsOpen}
          aria-controls={commentsShown ? commentsId : undefined}
          onClick={() => {
            setCommentsShown(true)
            setCommentsOpen((v) => !v)
          }}
        >
          <Icon name="comment" size={18} />
          {t('post.comments', { count: comments })}
        </button>
        <button type="button" className={styles.action}>
          <Icon name="share" size={18} />
          {t('post.share')}
        </button>
      </footer>

      {commentsShown && (
        <Comments
          post={post}
          id={commentsId}
          count={comments}
          onCountChange={(by) => setComments((n) => Math.max(0, n + by))}
          autoFocus={commentsOpen}
          hidden={!commentsOpen}
        />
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
          <p>{t(`post.delete.body.${right}`, { name })}</p>
          {right === 'author' && post.visibility === 'public' && <p>{t('post.delete.federated')}</p>}
        </ConfirmDialog>
      )}
    </Card>
  )
}

/**
 * Up to four pictures in a grid; the last one says how many more there are.
 * A picture opens in the viewer, which goes through all of them.
 */
function Gallery({ media, about }: { media: Image[]; about: () => PhotoAbout }) {
  const { t } = useTranslation()
  const [viewing, setViewing] = useState<PhotoViewing | null>(null)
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
          aria-haspopup="dialog"
          onClick={(e) => {
            // A new tab when asked for one (Ctrl, ⌘, Shift, middle button).
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
            e.preventDefault()
            setViewing({ photos: media, index: n, about: about() })
          }}
        >
          <img
            src={image.smallUrl}
            alt={image.altText ?? ''}
            width={image.width}
            height={image.height}
            loading="lazy"
            decoding="async"
          />
          {image.altText && (
            <span className={styles.altBadge} aria-hidden="true">
              ALT
            </span>
          )}
          {more > 0 && n === shown.length - 1 && (
            <span className={styles.more} aria-hidden="true">
              +{more}
            </span>
          )}
        </a>
      ))}
      <PhotoViewer viewing={viewing} onChange={setViewing} />
    </div>
  )
}
