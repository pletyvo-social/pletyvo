import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { initialOf, useMyProfile } from '../lib/myProfile'
import { cleanPostHtml, postPlainText } from '../lib/postHtml'
import { deleteRight, placeOf, setPinned, type Post, type SharedPost } from '../lib/posts'
import { useLike } from '../lib/useLike'
import { useFormatRelative } from '../lib/time'
import { actorName, avatarColorOf, avatarOf, isDeletedPersona, serverOf, type Image } from '../lib/views'
import { ActorLink } from './ActorLink'
import { AuthorChip, AuthorName, ModeratorsLine, PlayedBy } from './AuthorMarks'
import { Avatar } from './Avatar'
import { Card } from './Card'
import { Comments } from './Comments'
import { ConfirmDialog } from './ConfirmDialog'
import { Icon } from './Icon'
import { Menu, type MenuItem } from './Menu'
import { type PhotoAbout, PhotoViewer, type PhotoViewing } from './PhotoViewer'
import { ShareDialog } from './ShareDialog'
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
  /** Starts with the comments open, e.g. on the post's own page. */
  commentsOpenAtStart?: boolean
  /** Called once the post was pinned or unpinned, with the post as it is now: the wall's order changed. */
  onPinChange?: (post: Post) => void
}

export function PostCard({
  post,
  wallHandle,
  showServer = false,
  showHandle = true,
  onDelete,
  commentsOpenAtStart = false,
  onPinChange,
}: Props) {
  const { t } = useTranslation()
  const formatTime = useFormatRelative()
  const { profile: mine } = useMyProfile()
  const author = post.author
  const name = isDeletedPersona(author) ? t('persona.deleted') : actorName(author)
  const look = avatarOf(author)
  const [pinError, setPinError] = useState(false)
  // As the last pin or unpin from here left it, until the post comes again.
  const [pinnedHere, setPinnedHere] = useState<{ of: Post; pinned: boolean } | null>(null)
  // A newer copy of the post (its list changed, or was read again) says it itself.
  const pinned = pinnedHere?.of === post ? pinnedHere.pinned : post.pinned
  const html = useMemo(() => cleanPostHtml(post.content), [post.content])
  const like = useLike(post.id, post.likes)
  const [confirming, setConfirming] = useState(false)
  const [commentsOpen, setCommentsOpen] = useState(commentsOpenAtStart)
  // Opened by the person, not at the start: only then the comment field takes the focus.
  const [commentsAsked, setCommentsAsked] = useState(false)
  // Once opened, the list stays mounted when collapsed, so a draft isn't lost.
  const [commentsShown, setCommentsShown] = useState(commentsOpenAtStart)
  const [comments, setComments] = useState(post.comments)
  const commentsId = useId()
  const right = onDelete ? deleteRight(post, mine.handle) : null
  const [sharing, setSharing] = useState(false)
  // The share made from here, to say so and open it: the list it's in doesn't take it in.
  const [sharedId, setSharedId] = useState<string | null>(null)
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle')
  const shareRoot = useRef<HTMLDivElement>(null)
  const place = placeOf(post)

  const onOtherWall = post.wall.id !== author.id
  // On the wall's own page: "wrote on the wall"; elsewhere: "Author ▸ Wall".
  const onShownWall = wallHandle !== undefined && post.wall.handle === wallHandle
  const note = onOtherWall && onShownWall && post.wall.type === 'person' ? t('post.wroteOnWall') : undefined
  const shownWall = onOtherWall && !onShownWall ? post.wall : undefined

  const audience =
    post.visibility === 'followers'
      ? t(
          place === 'group'
            ? 'post.audience.members'
            : place === 'ownWall'
              ? 'post.audience.friends'
              : 'post.audience.private',
        )
      : post.visibility === 'wall_only'
        ? t(place === 'group' ? 'post.audience.groupOnly' : 'post.audience.wallOnly')
        : undefined

  async function pin(next: boolean) {
    setPinError(false)
    try {
      const now = await setPinned(post.id, next)
      setPinnedHere({ of: post, pinned: now.pinned })
      onPinChange?.(now)
    } catch {
      setPinError(true)
    }
  }

  const menu: MenuItem[] = [
    ...(post.permissions.pin
      ? [
          pinned
            ? { id: 'unpin', label: t('post.unpin'), icon: 'pin' as const, onSelect: () => void pin(false) }
            : { id: 'pin', label: t('post.pin'), icon: 'pin' as const, onSelect: () => void pin(true) },
        ]
      : []),
    ...(right ? [{ id: 'delete', label: t('post.delete.action'), icon: 'trash' as const, onSelect: () => setConfirming(true) }] : []),
  ]

  const server = serverOf(author.handle)

  useEffect(() => {
    if (copied !== 'done') return
    const timer = setTimeout(() => setCopied('idle'), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(post.url)
      setCopied('done')
    } catch {
      setCopied('failed')
    }
  }

  // The chosen item goes with the menu, and the focus with it: back to the Share button,
  // which a dialog opened from here also gives it back to when it closes.
  const focusShare = () => shareRoot.current?.querySelector<HTMLButtonElement>('button')?.focus()
  const copyItem: MenuItem = {
    id: 'copy',
    label: t('share.copyLink'),
    icon: 'link',
    onSelect: () => {
      focusShare()
      void copyLink()
    },
  }
  const wallItem: MenuItem = {
    id: 'wall',
    label: t('share.onWall'),
    icon: 'repost',
    onSelect: () => {
      focusShare()
      setSharing(true)
    },
  }
  // Copying the link works for any post, so the button is always there.
  const shareMenu = post.permissions.share ? [wallItem, copyItem] : [copyItem]

  return (
    <Card
      as="article"
      className={[styles.post, pinned && styles.pinned].filter(Boolean).join(' ')}
      data-post-id={post.id}
      tabIndex={-1}
    >
      {pinned && (
        <p className={styles.pinnedLabel}>
          <Icon name="pin" size={14} />
          {t('post.pinned')}
        </p>
      )}
      <header className={styles.head}>
        <Avatar initial={initialOf(name)} color={look.color} src={look.src} shape={look.shape} dashed={look.dashed} banned={look.banned} />
        <div className={styles.meta}>
          <div className={styles.byline}>
            <AuthorName actor={author} className={styles.author} />
            <AuthorChip actor={author} />
            {author.verified && <VerifiedBadge server={serverOf(author.handle)} />}
            {note && <span className={styles.note}> {note}</span>}
            {post.share && <span className={styles.note}> {t('share.note')}</span>}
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
            <PlayedBy writtenBy={post.writtenBy} />
            {showHandle && author.handle && author.type === 'person' && <>{author.handle} · </>}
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
      <ModeratorsLine author={author} writtenBy={post.writtenBy} />
      {pinError && (
        <p role="alert" className={styles.pinError}>
          {t('post.pinFailed')}
        </p>
      )}

      {/* The server's HTML from escaped plain text, cleaned again: <p>, <br> and http(s) links only. */}
      {/* A share may come without words of its own. */}
      {html && <div className={styles.text} dangerouslySetInnerHTML={{ __html: html }} />}

      {post.media.length > 0 && (
        <Gallery
          media={post.media}
          about={() => ({
            name,
            // The viewer covers the page, so it names the wall even where the card leaves it out.
            detail: [onOtherWall && actorName(post.wall), formatTime(post.createdAt)].filter(Boolean).join(' · '),
            avatar: {
              initial: initialOf(name),
              color: avatarColorOf(author.handle ?? author.id),
              src: author.avatar?.smallUrl,
              banned: author.banned,
            },
            caption: postPlainText(post.content) || undefined,
          })}
        />
      )}

      {post.share && <SharedEmbed post={post.share.post} />}

      <footer className={styles.actions}>
        <button
          type="button"
          className={[styles.action, styles.like].join(' ')}
          aria-pressed={like.liked}
          aria-label={`${t('post.like')}, ${t('post.likes', { count: like.count })}`}
          onClick={like.toggle}
        >
          <Icon name="heart" size={18} filled={like.liked} />
          <span className={styles.count}>{like.count}</span>
        </button>
        <button
          type="button"
          className={styles.action}
          aria-expanded={commentsOpen}
          aria-controls={commentsShown ? commentsId : undefined}
          onClick={() => {
            setCommentsShown(true)
            setCommentsAsked(true)
            setCommentsOpen((v) => !v)
          }}
        >
          <Icon name="comment" size={18} />
          {t('post.comments', { count: comments })}
        </button>
        <div ref={shareRoot} className={styles.share}>
          <Menu
            items={shareMenu}
            label={t('post.share')}
            buttonClassName={styles.action}
            trigger={
              <>
                <Icon name={copied === 'done' ? 'check' : 'share'} size={18} />
                {t('post.share')}
              </>
            }
          />
        </div>
      </footer>
      {like.failed && (
        <p className={styles.likeError} role="alert">
          {t('post.likeFailed')}
        </p>
      )}
      {/* Both always there, so screen readers hear the change; a copied link shows only as the check above. */}
      <p role="status" className={copied === 'failed' ? styles.copyFailed : 'visually-hidden'}>
        {copied === 'done' ? t('share.copied') : copied === 'failed' ? t('share.copyFailed') : ''}
      </p>
      <p role="status" className={sharedId ? styles.shared : 'visually-hidden'}>
        {sharedId && (
          <>
            <Icon name="check" size={16} />
            {t('share.done')} <Link to={`/p/${sharedId}`}>{t('share.view')}</Link>
          </>
        )}
      </p>

      {commentsShown && (
        <Comments
          post={post}
          id={commentsId}
          count={comments}
          onCountChange={(by) => setComments((n) => Math.max(0, n + by))}
          autoFocus={commentsOpen && commentsAsked}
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
          {/* Other servers get public posts, and those for friends on the author's own wall. */}
          {right === 'author' && (post.visibility === 'public' || (post.visibility === 'followers' && place === 'ownWall')) && (
            <p>{t('post.delete.federated')}</p>
          )}
        </ConfirmDialog>
      )}

      {post.permissions.share && (
        <ShareDialog
          open={sharing}
          post={post}
          // Sharing a share shares what it shares.
          preview={<SharedEmbed post={post.share ? post.share.post : post} preview />}
          onClose={() => setSharing(false)}
          onShared={(share) => {
            setSharing(false)
            setSharedId(share.id)
          }}
        />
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

/**
 * The post a share shares, small and framed under the sharer's words. It
 * opens that post: its page here, or its own server's for one from elsewhere
 * (the author's handle says which); in the share dialog it opens nothing.
 * Null when the post is gone or hidden from the viewer.
 */
function SharedEmbed({ post, preview = false }: { post: SharedPost | null; preview?: boolean }) {
  const { t } = useTranslation()
  const formatTime = useFormatRelative()
  const { profile: mine } = useMyProfile()
  const html = useMemo(() => cleanPostHtml(post?.content ?? ''), [post?.content])
  if (!post) return <p className={styles.gone}>{t('share.unavailable')}</p>

  const author = post.author
  const name = actorName(author)
  const timeText = formatTime(post.createdAt)
  const time = <time dateTime={post.createdAt}>{timeText}</time>
  const local = serverOf(author.handle) === serverOf(mine.handle)
  return (
    <div className={styles.embed} role="group" aria-label={t('share.embedLabel')} data-preview={preview || undefined}>
      <div className={styles.embedHead}>
        <Avatar
          initial={initialOf(name)}
          color={avatarColorOf(author.handle ?? author.id)}
          src={author.avatar?.smallUrl}
          size={28}
          shape={author.type === 'group' ? 'square' : 'round'}
          banned={author.banned}
        />
        <div className={styles.embedByline}>
          <span className={styles.author}>{name}</span>
          {author.verified && <VerifiedBadge server={serverOf(author.handle)} />}
          <span className={styles.embedTime}>
            {' · '}
            {/* The whole box opens the post: this link covers it (see .embedLink). */}
            {preview ? (
              time
            ) : local ? (
              <Link to={`/p/${post.id}`} className={styles.embedLink} aria-label={t('share.openEmbed', { time: timeText })}>
                {time}
              </Link>
            ) : (
              <a
                href={post.url}
                className={styles.embedLink}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t('share.openEmbed', { time: timeText })}
              >
                {time}
              </a>
            )}
          </span>
        </div>
      </div>
      {html && <div className={`${styles.text} ${styles.embedText}`} dangerouslySetInnerHTML={{ __html: html }} />}
      {post.media.length > 0 && (
        <Gallery
          media={post.media}
          about={() => ({
            name,
            detail: timeText,
            avatar: {
              initial: initialOf(name),
              color: avatarColorOf(author.handle ?? author.id),
              src: author.avatar?.smallUrl,
              banned: author.banned,
            },
            caption: postPlainText(post.content) || undefined,
          })}
        />
      )}
    </div>
  )
}
