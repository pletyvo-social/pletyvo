import { Sheet, SentSticker, StickerPicker } from './Stickers'
import { QuickReactions, ReactionChips } from './Reactions'
import { type FormEvent, type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { errorText } from '../lib/api'
import { insertAtCaret } from '../lib/insertAtCaret'
import { asOf, type Identity } from '../lib/personas'
import { COMMENT_LIMIT, type Comment, deleteComment, fetchComments, mergeComments, postComment } from '../lib/comments'
import { initialOf, nameOf, useMyProfile } from '../lib/myProfile'
import { useDraftImages } from '../lib/draftImages'
import { cleanPostHtml, postPlainText, postSource } from '../lib/postHtml'
import { editWords, POST_LIMITS, type Post } from '../lib/posts'
import { useLike } from '../lib/useLike'
import { useReactions } from '../lib/useReactions'
import { fetchReactors, type ReactorPage } from '../lib/reactions'
import { useFormatRelative } from '../lib/time'
import { actorName, actorPath, avatarColorOf, serverOf, signedName } from '../lib/views'
import { AuthorChip, AuthorName, ModeratorsLine, PlayedBy } from './AuthorMarks'
import { useCommentIdentities, useCommentsWaiting } from '../lib/groupIdentities'
import { ActorAvatar } from './ActorAvatar'
import { Avatar } from './Avatar'
import { ConfirmDialog } from './ConfirmDialog'
import { EditForm } from './EditForm'
import { DraftImagePreviews } from './DraftImages'
import { Gallery } from './Gallery'
import { Icon } from './Icon'
import styles from './Comments.module.css'

/** Comments shown when the list opens; older ones come a page at a time. */
const FIRST_PAGE = 3
const PAGE_SIZE = 20
/** The counter shows once this few characters are left. */
const COUNTER_FROM = 200

type Props = {
  post: Post
  /** The id of the list, for the button that opens it (`aria-controls`). */
  id: string
  /** How many comments the post has now, as the card shows it. */
  count: number
  /** The viewer added (1) or deleted (-1) one. */
  onCountChange: (by: number) => void
  /** Puts the cursor in the field once the list opens. */
  autoFocus?: boolean
  /** Collapsed: still mounted, so a draft or a comment being sent is kept. */
  hidden?: boolean
}

type State = {
  status: 'loading' | 'ready' | 'failed'
  /** Oldest first, as shown. */
  items: Comment[]
  /** For the next, older page; null once there is none. */
  cursor: string | null
  more: 'idle' | 'loading' | 'failed'
}

/**
 * A post's comments: a flat list, oldest to newest, the latest few first,
 * and the form for a new one when the viewer may comment.
 */
export function Comments({ post, id, count, onCountChange, autoFocus = false, hidden = false }: Props) {
  const { t } = useTranslation()
  const { profile: mine } = useMyProfile()
  const waiting = useCommentsWaiting(post.wall.id)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<State>({ status: 'loading', items: [], cursor: null, more: 'idle' })
  const [deleting, setDeleting] = useState<Comment | null>(null)
  const [deleteError, setDeleteError] = useState('')
  const [answering, setAnswering] = useState<Comment | null>(null)

  useEffect(() => {
    let live = true
    fetchComments(post.id, FIRST_PAGE).then(
      (page) => {
        if (!live) return
        // Keeps a comment sent while the list was loading, and doesn't show it twice.
        setState((s) => ({
          status: 'ready',
          items: mergeComments(s.items, page.items),
          cursor: page.nextCursor,
          more: 'idle',
        }))
      },
      () => {
        if (live) setState((s) => ({ ...s, status: 'failed' }))
      },
    )
    return () => {
      live = false
    }
  }, [post.id, attempt])

  function loadEarlier() {
    if (!state.cursor || state.more === 'loading') return
    setState((s) => ({ ...s, more: 'loading' }))
    fetchComments(post.id, PAGE_SIZE, state.cursor).then(
      (page) =>
        setState((s) => ({
          ...s,
          items: mergeComments(s.items, page.items),
          cursor: page.nextCursor,
          more: 'idle',
        })),
      () => setState((s) => ({ ...s, more: 'failed' })),
    )
  }

  async function remove(comment: Comment) {
    setDeleting(null)
    setDeleteError('')
    try {
      await deleteComment(comment)
      setState((s) => ({
        ...s,
        items: s.items
          .filter((c) => c.id !== comment.id)
          .map((c) => (c.replyTo?.id === comment.id ? { ...c, replyTo: null } : c)),
      }))
      setAnswering((now) => (now?.id === comment.id ? null : now))
      onCountChange(-1)
    } catch {
      setDeleteError(t('comments.delete.failed'))
    }
  }

  const earlier = state.cursor ? Math.max(count - state.items.length, 1) : 0

  return (
    <section id={id} className={styles.comments} aria-label={t('comments.title')} hidden={hidden}>
      {state.status === 'loading' && <p className={styles.note}>{t('comments.loading')}</p>}
      {state.status === 'failed' && (
        <p className={styles.note}>
          {t('comments.loadFailed')}{' '}
          <button type="button" className={styles.linkButton} onClick={() => setAttempt((n) => n + 1)}>
            {t('comments.retry')}
          </button>
        </p>
      )}

      {state.status === 'ready' && (
        <>
          {earlier > 0 && (
            <button type="button" className={styles.linkButton} onClick={loadEarlier} disabled={state.more === 'loading'}>
              {state.more === 'failed' ? t('comments.earlierFailed') : t('comments.earlier', { count: earlier })}
            </button>
          )}
          {state.items.length === 0 ? (
            <p className={styles.note}>{post.permissions.comment ? t('comments.empty') : t('comments.emptyReadOnly')}</p>
          ) : (
            <ul className={styles.list}>
              {state.items.map((comment) => (
                <CommentItem
                  key={comment.id}
                  comment={comment}
                  canReact={!post.wordsOnly}
                  answersShown={state.items.some((c) => c.id === comment.replyTo?.id)}
                  onReply={
                    post.permissions.comment && !post.wordsOnly && !waiting ? () => setAnswering({ ...comment }) : undefined
                  }
                  onEdited={(now) => setState((s) => ({ ...s, items: s.items.map((c) => (c.id === now.id ? now : c)) }))}
                  onDelete={() => setDeleting(comment)}
                />
              ))}
            </ul>
          )}
          {deleteError && (
            <p className={styles.error} role="alert">
              {deleteError}
            </p>
          )}
        </>
      )}

      {waiting ? null : post.permissions.comment ? (
        <CommentForm
          postId={post.id}
          wallId={post.wall.id}
          pictures={!post.wordsOnly}
          autoFocus={autoFocus}
          answering={answering}
          onAnswered={() => setAnswering(null)}
          onPosted={(comment) => {
            setState((s) => ({ ...s, items: mergeComments(s.items, [comment]) }))
            onCountChange(1)
          }}
        />
      ) : (
        post.wall.type === 'group' &&
        post.wall.username && (
          <p className={styles.note}>
            {t('comments.membersOnly')} <Link to={actorPath(post.wall, mine.handle)}>{t('comments.join')}</Link>
          </p>
        )
      )}

      <ConfirmDialog
        open={deleting !== null}
        title={t('comments.delete.title')}
        confirmLabel={t('comments.delete.confirm')}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) void remove(deleting)
        }}
      >
        <p>{t('comments.delete.body')}</p>
      </ConfirmDialog>
    </section>
  )
}

function CommentItem({
  comment,
  canReact,
  answersShown,
  onReply,
  onEdited,
  onDelete,
}: {
  comment: Comment
  canReact: boolean
  /** Whether the comment it answers is in the list, to lead to it. */
  answersShown: boolean
  /** Starts an answer to it; none when the viewer may not comment. */
  onReply?: () => void
  onEdited: (now: Comment) => void
  onDelete: () => void
}) {
  const { t } = useTranslation()
  const formatTime = useFormatRelative()
  const { profile: mine } = useMyProfile()
  const author = comment.author
  const name = signedName(author)
  const server = author.type === 'person' ? serverOf(author.handle) : undefined
  const html = useMemo(() => cleanPostHtml(comment.content), [comment.content])
  const like = useLike(comment.id, comment.likes)
  const reactions = useReactions(comment.id, comment.reactions.items)
  const [picking, setPicking] = useState<DOMRect>()
  const [showingWho, setShowingWho] = useState(false)
  const [editing, setEditing] = useState(false)
  return (
    <li className={styles.item} id={elementIdOf(comment.id)} tabIndex={-1}>
      <ActorAvatar actor={author} size={32} />
      <div className={styles.body}>
        <div className={styles.bubble}>
          <div className={styles.byline}>
            <AuthorName actor={author} className={styles.author} />
            <AuthorChip actor={author} />
            {server && <span className={styles.server}>{server}</span>}
          </div>
          {comment.replyTo && (
            <div className={styles.answers}>
              {answersShown ? (
                <button type="button" className={styles.metaButton} onClick={() => showComment(comment.replyTo!.id!)}>
                  {t('comments.reply.to', { name: signedName(comment.replyTo.author) })}
                </button>
              ) : (
                t('comments.reply.to', { name: signedName(comment.replyTo.author) })
              )}
            </div>
          )}
          {/* The server's HTML from escaped plain text, cleaned again, as for posts. */}
          {/* A comment of photos alone has none. */}
          {editing ? (
            <EditForm
              text={postSource(comment.content)}
              label={t('comments.edit.label')}
              limit={COMMENT_LIMIT}
              mayBeEmpty={comment.media.length > 0}
              onSave={async (text) => {
                const { content, editedAt } = await editWords(comment.id, text)
                onEdited({ ...comment, content, editedAt })
                setEditing(false)
              }}
              onCancel={() => setEditing(false)}
            />
          ) : (
            html && <div className={styles.text} dangerouslySetInnerHTML={{ __html: html }} />
          )}
        </div>
        {comment.sticker && <SentSticker mine={author.handle === mine.handle && !mine.admin} item={comment.sticker} size={120} />}
        {!comment.sticker && !html && !comment.media.length && <small>{t('stickers.removed')}</small>}
        {comment.media.length > 0 && (
          <Gallery
            size="sm"
            className={styles.gallery}
            media={comment.media}
            about={() => ({
              name,
              detail: formatTime(comment.createdAt),
              avatar: { actor: author },
              caption: postPlainText(comment.content) || undefined,
            })}
          />
        )}
        <ModeratorsLine author={author} writtenBy={comment.writtenBy} />
        <ReactionChips
          className={styles.reactions}
          items={reactions.items}
          onToggle={canReact ? (emoji) => reactions.set(emoji) : undefined}
          who={() => fetchReactors(comment.id).then(namesOf)}
          onWho={() => setShowingWho(true)}
        />
        <div className={styles.meta}>
          <PlayedBy writtenBy={comment.writtenBy} />
          <time dateTime={comment.createdAt}>{formatTime(comment.createdAt)}</time>
          {comment.editedAt && <> · {t('edit.edited')}</>}
          {onReply && (
            <>
              <span aria-hidden="true"> · </span>
              <button
                type="button"
                className={styles.metaButton}
                onClick={onReply}
                aria-label={t('comments.reply.actionOf', { name })}
              >
                {t('comments.reply.action')}
              </button>
            </>
          )}
          {comment.permissions.edit && !editing && (
            <>
              <span aria-hidden="true"> · </span>
              <button
                type="button"
                className={styles.metaButton}
                onClick={() => setEditing(true)}
                aria-label={t('comments.edit.actionOf', { name })}
              >
                {t('comments.edit.action')}
              </button>
            </>
          )}
          {comment.permissions.delete && (
            <>
              <span aria-hidden="true"> · </span>
              <button
                type="button"
                className={styles.metaButton}
                onClick={onDelete}
                aria-label={t('comments.delete.actionOf', { name })}
              >
                {t('comments.delete.action')}
              </button>
            </>
          )}
          <span aria-hidden="true"> · </span>
          <button
            type="button"
            className={[styles.metaButton, styles.like, like.liked && styles.liked].filter(Boolean).join(' ')}
            aria-pressed={like.liked}
            aria-label={`${t('post.like')}, ${t('post.likes', { count: like.count })}`}
            onClick={like.toggle}
          >
            <Icon name="heart" size={12} filled={like.liked} />
            {/* None at 0: room kept for it would push the dot before React off-centre. */}
            {like.count > 0 && <span className={styles.count}>{like.count}</span>}
          </button>
          {canReact && (
            <>
              <span aria-hidden="true"> · </span>
              <button
                type="button"
                className={[styles.metaButton, styles.like].join(' ')}
                aria-label={t('comments.react')}
                title={t('comments.react')}
                aria-expanded={!!picking}
                onClick={(e) => setPicking(picking ? undefined : e.currentTarget.getBoundingClientRect())}
              >
                <Icon name="smile" size={12} />
              </button>
            </>
          )}
        </div>
        {like.failed && (
          <p className={styles.error} role="alert">
            {t('post.likeFailed')}
          </p>
        )}
        {reactions.failed && (
          <p className={styles.error} role="alert">
            {t('comments.reactFailed')}
          </p>
        )}
        {picking && (
          <Sheet title={t('reactions.title')} anchor={picking} close={() => setPicking(undefined)}>
            <QuickReactions
              current={reactions.mine}
              onPick={(emoji) => {
                setPicking(undefined)
                reactions.set(emoji)
              }}
            />
          </Sheet>
        )}
        {showingWho && <WhoReacted commentId={comment.id} close={() => setShowingWho(false)} />}
      </div>
    </li>
  )
}

const elementIdOf = (id: string) => `comment-${id}`

/** Brings a comment of the list into view, and the focus to it. */
function showComment(id: string) {
  const element = document.getElementById(elementIdOf(id))
  element?.scrollIntoView({ block: 'center' })
  element?.focus({ preventScroll: true })
}

const namesOf = (page: ReactorPage) => page.items.map((each) => ({ name: actorName(each.actor), emoji: each.emoji }))

/** Everyone who reacted to a comment, each with their emoji, the newest first. */
function WhoReacted({ commentId, close }: { commentId: string; close: () => void }) {
  const { t } = useTranslation()
  const [page, setPage] = useState<ReactorPage | 'failed'>()
  const [more, setMore] = useState<'idle' | 'loading' | 'failed'>('idle')
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    fetchReactors(commentId).then(
      (found) => live.current && setPage(found),
      () => live.current && setPage('failed'),
    )
    return () => {
      live.current = false
    }
  }, [commentId])
  const showMore = () => {
    if (!page || page === 'failed' || !page.nextCursor || more === 'loading') return
    setMore('loading')
    fetchReactors(commentId, page.nextCursor).then(
      (next) => {
        if (!live.current) return
        setPage({ items: [...page.items, ...next.items], nextCursor: next.nextCursor })
        setMore('idle')
      },
      () => live.current && setMore('failed'),
    )
  }
  return (
    <Sheet title={t('reactions.who')} close={close}>
      {page === 'failed' ? (
        <p>{t('reactions.loadFailed')}</p>
      ) : !page ? (
        <p>…</p>
      ) : (
        <>
          <ul className={styles.reactors}>
            {page.items.map(({ actor, emoji }) => (
              <li key={actor.id}>
                <ActorAvatar actor={actor} size={28} />
                <span className={styles.reactorName}>{actorName(actor)}</span>
                <span className={styles.reactorEmoji}>{emoji}</span>
              </li>
            ))}
          </ul>
          {more === 'failed' && <p role="alert">{t('reactions.loadFailed')}</p>}
          {page.nextCursor && (
            <button type="button" className={styles.metaButton} disabled={more === 'loading'} onClick={showMore}>
              {t('reactions.showMore')}
            </button>
          )}
        </>
      )}
    </Sheet>
  )
}

/** The avatar of whom the comment goes out as: a button that moves to the next one. */
function AsSwitch({ identity, onNext }: { identity: Identity; onNext: () => void }) {
  const { t } = useTranslation()
  const name = actorName(identity.actor)
  const label = t('comments.commentAs', { name })
  return (
    <button type="button" className={styles.asSwitch} aria-label={label} title={label} onClick={onNext}>
      <ActorAvatar actor={identity.actor} size={28} />
      <Icon name="chevronDown" size={12} />
    </button>
  )
}

/** Mac keyboards send with ⌘, others with Ctrl. */
const isApple = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

function CommentForm({
  postId,
  wallId,
  pictures: withPictures,
  autoFocus,
  answering,
  onAnswered,
  onPosted,
}: {
  postId: string
  wallId: string
  /** Whether pictures go with comments here. */
  pictures: boolean
  autoFocus: boolean
  /** The comment being answered. */
  answering: Comment | null
  /** It was answered, or the viewer changed their mind. */
  onAnswered: () => void
  onPosted: (comment: Comment) => void
}) {
  const { t } = useTranslation()
  const { profile: mine } = useMyProfile()
  // On a group's page: the user, their personas there, the group for a moderator.
  // The group's one remembered choice, shared with its post box.
  const ids = useCommentIdentities(wallId)
  const as = ids?.chosen
  function next() {
    if (!ids) return
    const at = ids.identities.findIndex((identity) => identity.key === ids.chosen.key)
    ids.choose(ids.identities[(at + 1) % ids.identities.length].key)
  }
  const fieldId = useId()
  const hintId = useId()
  const errorId = useId()
  const answeringId = useId()
  const field = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // What the picture picker refused; not the field's fault.
  const [problem, setProblem] = useState('')
  const pictures = useDraftImages({ kind: 'comment', limit: POST_LIMITS.media, onProblem: setProblem, locked: busy })

  // Grows with the text, up to the height CSS allows.
  useEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text])

  useEffect(() => {
    if (autoFocus) field.current?.focus()
  }, [autoFocus])

  // A new object each time Reply is pressed, so pressing it again comes back here.
  useEffect(() => {
    if (answering) field.current?.focus()
  }, [answering])

  const length = [...text.trim()].length
  const left = COMMENT_LIMIT - length
  // Words, pictures, or both; not before the pictures just picked are read.
  const canSend = (length > 0 || pictures.images.length > 0) && left >= 0 && !busy && !pictures.reading

  async function send(e?: FormEvent, stickerId?: string) {
    e?.preventDefault()
    if (busy || pictures.reading || (!stickerId && !canSend)) return
    setBusy(true)
    setError('')
    try {
      const draft = stickerId ? { text: '', images: [], stickerId } : { text, images: pictures.ready() }
      onPosted(await postComment(postId, answering ? { ...draft, replyTo: answering.id } : draft, as && asOf(as)))
      onAnswered()
      if (stickerId) return
      setText('')
      pictures.clear()
      setProblem('')
    } catch (err) {
      setError(t('comments.sendFailed', { reason: errorText(err) }))
    } finally {
      setBusy(false)
    }
    field.current?.focus()
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      void send()
    }
  }

  const name = nameOf(mine)
  const describedBy = [answering && answeringId, hintId, error && errorId].filter(Boolean).join(' ')

  return (
    <form
      className={styles.form}
      onSubmit={(e) => void send(e)}
      aria-busy={busy}
      // Pictures live only here: a hidden tab keeps them (lib/appUpdate.ts).
      data-unsent={pictures.images.length > 0 || pictures.reading || undefined}
    >
      {as ? (
        <AsSwitch identity={as} onNext={next} />
      ) : (
        <Avatar initial={initialOf(name)} color={avatarColorOf(mine.handle)} src={mine.avatarUrl} size={32} />
      )}
      <div className={styles.formBody}>
        <label htmlFor={fieldId} className="visually-hidden">
          {t('comments.label')}
        </label>
        {answering && (
          <p className={styles.answering} id={answeringId}>
            <span>{t('comments.reply.answering', { name: signedName(answering.author) })}</span>
            <button type="button" className={styles.metaButton} onClick={onAnswered} disabled={busy}>
              {t('comments.reply.cancel')}
            </button>
          </p>
        )}
        <div className={styles.row}>
          <textarea
            ref={field}
            id={fieldId}
            rows={1}
            className={styles.field}
            value={text}
            placeholder={t('comments.placeholder')}
            readOnly={busy}
            aria-invalid={left < 0 || error ? true : undefined}
            aria-describedby={describedBy}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={withPictures ? pictures.paste : undefined}
          />
          <StickerPicker
            disabled={busy || pictures.reading}
            warn={!!as && as.kind !== 'me'}
            onPick={withPictures ? (s) => void send(undefined, s.id) : undefined}
            onEmoji={(emoji) => {
              const value = field.current && insertAtCaret(field.current, emoji)
              if (value != null) setText(value)
            }}
          />
          {withPictures && pictures.input}
          {withPictures && (
            <button
              type="button"
              className={styles.attach}
              aria-label={t('comments.addImage')}
              title={t('comments.addImage')}
              disabled={pictures.full || busy}
              onClick={pictures.open}
            >
              <Icon name="image" size={18} />
            </button>
          )}
          <button
            type="submit"
            className={styles.send}
            aria-label={t('comments.send')}
            aria-disabled={!canSend}
            disabled={busy}
          >
            <Icon name="send" size={18} />
          </button>
        </div>
        <div data-sticker-dock="" className="sticker-dock" />
        <DraftImagePreviews draft={pictures} size="sm" />
        {/* There before it says anything, so a screen reader reads what comes. */}
        <p className={styles.problem} role="status">
          {problem}
        </p>
        <div className={styles.under}>
          <span id={hintId} className={styles.hint}>
            {t(isApple ? 'comments.hintMac' : 'comments.hint')}
          </span>
          {left <= COUNTER_FROM && (
            <span className={left < 0 ? styles.over : styles.counter} aria-live="polite">
              {left < 0 ? t('comments.over', { count: -left }) : t('comments.left', { count: left })}
            </span>
          )}
        </div>
        {error && (
          <p id={errorId} className={styles.error} role="alert">
            {error}
          </p>
        )}
      </div>
    </form>
  )
}
