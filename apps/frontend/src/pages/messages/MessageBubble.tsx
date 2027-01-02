import { conversationPath } from '@pletyvo/core/messages/api'
import type { ChatRow, Outgoing, Shown } from '@pletyvo/core/messages/chatThread'
import { messagingErrorText } from '@pletyvo/core/messages/errors'
import { type FileRef, isInlineImage, isRound, previewOf, videoInfo } from '@pletyvo/core/messages/files'
import { formatSize } from '@pletyvo/core/messages/format'
import { groupPath } from '@pletyvo/core/messages/groupApi'
import { isVideo } from '@pletyvo/core/messages/video'
import { countReactions } from '@pletyvo/core/reactions'
import { formatClock } from '@pletyvo/core/time'
import { actorName, serverOf } from '@pletyvo/core/views'
import type { ActorSummary, MessageAttachment } from '@pletyvo/types'
import { QuickReactions, ReactionChips } from '../../components/Reactions'
import { EmojiGrid } from '../../components/EmojiGrid'
import { Sheet, SentSticker } from '../../components/Stickers'
import { type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActorAvatar } from '../../components/ActorAvatar'
import { ActorLink } from '../../components/ActorLink'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Icon } from '../../components/Icon'
import { Menu, type MenuItem } from '../../components/Menu'
import { keyboardIsOpen } from '../../lib/fitAboveKeyboard'
import { attachmentBlob } from '../../lib/messages/attachmentCache'
import { saveFile, useObjectUrl } from './attachments'
import { MessageText } from './MessageText'
import styles from './Messages.module.css'
import { RoundPreview, RoundVideo } from './RoundVideo'
import { VideoMessage, VideoPreview } from './VideoMessage'
import { type Reactor, WhoReactedDialog } from './WhoReactedDialog'

/** What a message's menu and its "not sent" line do. */
type Actions = {
  retry: (clientId: string) => void
  discard: (clientId: string) => void
  cancel: (clientId: string) => void
  react: (messageId: string, emoji: string | null) => Promise<void>
  remove: (messageId: string) => Promise<void>
}

/**
 * One message: what it says once decrypted, or why it says nothing. Never
 * text that didn't decrypt. With `canReact` (a chat both took up, no
 * block), its menu starts with the quick reactions. `group`: who wrote it,
 * to be seen in a group with the first of their messages in a row, and
 * the people its reactions name.
 */
export function MessageBubble({
  shown,
  thread,
  otherName,
  remote,
  accepted,
  canReact = false,
  group,
}: {
  accepted: boolean
  shown: Shown
  thread: Actions
  otherName: string
  remote: boolean
  canReact?: boolean
  group?: { sender: ActorSummary | null; first: boolean; people: ReadonlyMap<string, ActorSummary> }
}) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? 'en'
  const [confirming, setConfirming] = useState(false)
  const [showingWho, setShowingWho] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  // Where a right click or a tap opened the menu; null: at its ⋯ (a long message's ⋯ may be out of view).
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle')
  const [reactError, setReactError] = useState<unknown>(null)
  // Every emoji, opened from the chevron: where the bubble is.
  const [allEmoji, setAllEmoji] = useState<DOMRect>()
  const bubble = useRef<HTMLDivElement>(null)
  // What went down on the bubble last, and whether its menu was open then (before an outside press closed it).
  const press = useRef<{ pointer: string; menuWasOpen: boolean } | null>(null)

  useEffect(() => {
    if (copied !== 'done') return
    const timer = setTimeout(() => setCopied('idle'), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  if (shown.kind === 'outgoing') {
    const { outgoing } = shown
    const failed = outgoing.state === 'failed'
    const onTheWay = !failed && outgoing.progress !== null && outgoing.progress < 1
    const percent = Math.round((outgoing.progress ?? 0) * 100)
    return (
      <li className={styles.line} data-mine="">
        <div className={styles.bubble} data-mine="" data-bare={isRoundAlone(outgoing.text, outgoing.files) ? '' : undefined} data-pending={failed ? undefined : ''}>
          <Sender mine name={otherName} />
          {outgoing.sticker && <SentSticker item={outgoing.sticker} size={140} mine />}
          {outgoing.text && <MessageText text={outgoing.text} />}
          {outgoing.files.length > 0 && (
            <ul className={styles.files}>
              {outgoing.files.map((file, i) => (
                <li key={i}>
                  <OutgoingFile file={file} outgoing={outgoing} />
                </li>
              ))}
            </ul>
          )}
        </div>
        {failed ? (
          <p className={styles.sendError} role="alert">
            {t('messages.bubble.notSent')} {messagingErrorText(outgoing.error, { remote })}{' '}
            <span className={styles.sendActions}>
              <button
                type="button"
                className={styles.linkButton}
                onMouseDown={keepKeyboard}
                onClick={() => thread.retry(outgoing.clientId)}
              >
                {t('app.retry')}
              </button>{' '}
              <button
                type="button"
                className={styles.linkButton}
                onMouseDown={keepKeyboard}
                onClick={() => thread.discard(outgoing.clientId)}
              >
                {t('messages.bubble.discard')}
              </button>
            </span>
          </p>
        ) : (
          <p className={styles.sending}>
            {/* Told once: the percent changes all the time. */}
            <span className="visually-hidden" role="status">
              {t('messages.bubble.sending')}
            </span>
            {onTheWay ? (
              <span role="progressbar" aria-label={t('messages.bubble.sending')} aria-valuenow={percent}>
                {t('messages.bubble.progress', { percent })}
              </span>
            ) : (
              <span aria-hidden="true">{t('messages.bubble.sending')}</span>
            )}{' '}
            {onTheWay && (
              <button type="button" className={`${styles.linkButton} ${styles.noteButton}`} onMouseDown={keepKeyboard} onClick={() => thread.cancel(outgoing.clientId)}>
                {t('common.cancel')}
              </button>
            )}
          </p>
        )}
      </li>
    )
  }

  const { row, readout } = shown
  const mine = row.mine
  const time = formatClock(row.createdAt, locale)
  const notice =
    readout.status === 'deleted'
      ? t('messages.bubble.deleted')
      : readout.status === 'waiting'
        ? t('messages.bubble.waiting')
        : readout.status === 'unverified'
          ? t('messages.bubble.unverified', { name: otherName })
          : readout.status === 'unreadable'
            ? t('messages.bubble.unreadable')
            : null

  const sticker = readout.status === 'ok' && readout.payload.type === 'sticker' ? readout.payload.sticker : null
  const said = readout.status === 'ok' && readout.payload.type === 'text' ? readout.payload : null
  const text = said?.text ?? ''
  const chatPath = group ? groupPath(row.conversationId) : conversationPath(row.conversationId)
  const own = said ? (said.attachments as FileRef[]).filter((ref) => previewOf(ref) === null) : []
  const roundAlone = isRoundAlone(text, own)
  const items: MenuItem[] = []
  if (said && text.trim()) items.push({ id: 'copy', label: t('messages.bubble.copy'), icon: 'copy', onSelect: () => void copy() })
  // A round video has no other way to be saved, whatever is said with it.
  const rounds = own.flatMap((ref) => {
    const file = videoInfo(ref)?.round && row.attachments.find((attachment) => attachment.ref === ref.id)
    return file ? [{ ref, file }] : []
  })
  if (rounds.length > 0)
    items.push({
      id: 'save',
      label: t('messages.file.save'),
      icon: 'download',
      onSelect: () => {
        setError(null)
        for (const { ref, file } of rounds) attachmentBlob(chatPath, file, ref).then((blob) => saveFile(blob, ref.name), setError)
      },
    })
  const reactors: Reactor[] = group ? shown.reactions.map(({ emoji, actorUri = '', mine }) => ({ actor: group.people.get(actorUri) ?? null, emoji, mine })) : []
  if (reactors.length > 0) items.push({ id: 'who', label: t('reactions.who'), icon: 'smile', onSelect: () => setShowingWho(true) })
  if ((said || sticker) && mine) items.push({ id: 'delete', label: t('messages.bubble.delete'), icon: 'trash', onSelect: () => setConfirming(true) })
  const reactable = canReact && (said !== null || sticker !== null)
  const hasMenu = items.length > 0 || reactable
  const myReaction = shown.reactions.find((reaction) => reaction.mine)?.emoji ?? null

  function react(emoji: string | null) {
    setMenuOpen(false)
    setAllEmoji(undefined)
    setReactError(null)
    thread.react(row.id, emoji).catch(setReactError)
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied('done')
    } catch {
      setCopied('failed')
    }
  }

  const named = group?.first && !mine && group.sender
  return (
    <li className={styles.line} data-mine={mine || undefined} data-group={group && !mine ? '' : undefined}>
      {named && <ActorAvatar actor={named} size={28} className={styles.senderAvatar} />}
      <div
        ref={bubble}
        className={styles.bubble}
        data-mine={mine || undefined}
        data-notice={notice ? '' : undefined}
        data-bare={roundAlone ? '' : undefined}
        // A text alone ends with its time, on its last line (Messages.module.css).
        data-tail={said && said.attachments.length === 0 ? '' : undefined}
        style={{ '--time-ch': time.length } as CSSProperties}
        onPointerDown={hasMenu ? (e) => (press.current = { pointer: e.pointerType, menuWasOpen: menuOpen }) : undefined}
        onMouseDown={
          hasMenu
            ? (e) => {
                // A tap for the menu leaves the field its focus, and a phone its
                // keyboard: as that closes the thread moves, and the menu goes.
                if (keyboardIsOpen() && !(e.target as Element).closest(OWN_TAP)) e.preventDefault()
              }
            : undefined
        }
        onContextMenu={
          hasMenu
            ? (e) => {
                // A long press on a touch screen stays the browser's: it selects text.
                const touch = press.current?.pointer === 'touch'
                press.current = null
                if (touch || (e.target as Element).closest(OWN_MENU) || selectedWithin(e.currentTarget)) return
                e.preventDefault()
                // The keyboard's menu key gives no point: then at ⋯.
                setMenuAt(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : null)
                setMenuOpen(true)
              }
            : undefined
        }
        onClick={
          hasMenu
            ? (e) => {
                // A tap opens the menu; a mouse click leaves the text to select.
                const tap = press.current
                if (tap?.pointer !== 'touch' && tap?.pointer !== 'pen') return
                if (tap.menuWasOpen || (e.target as Element).closest(OWN_TAP) || selectedWithin(e.currentTarget)) return
                setMenuAt(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : null)
                setMenuOpen(true)
              }
            : undefined
        }
      >
        {named ? (
          <ActorLink actor={named} className={styles.senderName}>
            {otherName}
            {remote && <small> {serverOf(named.handle)}</small>}
          </ActorLink>
        ) : (
          <Sender mine={mine} name={otherName} />
        )}
        {notice ? (
          <p className={styles.notice}>
            {readout.status === 'waiting' ? <Icon name="clock" size={16} /> : <Icon name="lock" size={16} />}
            {notice}
          </p>
        ) : sticker ? (
          remote && !mine && !accepted ? <small>{t('stickers.one')}</small> : <SentSticker item={sticker} size={140} mine={mine} sender={remote && !mine ? row.senderUri : undefined} />
        ) : said ? (
          <>
            {said.text && <MessageText text={said.text} />}
            {said.attachments.length > 0 && <Attachments chatPath={chatPath} row={row} refs={said.attachments as FileRef[]} remote={remote} name={mine ? t('messages.round.you') : otherName} />}
          </>
        ) : null}
        <span className={styles.meta}>
          <time dateTime={row.createdAt}>{time}</time>
          {hasMenu && (
            <Menu
              label={t('messages.bubble.actions')}
              buttonClassName={styles.bubbleMenu}
              trigger={<Icon name="more" size={16} />}
              items={items}
              top={
                reactable ? (
                  <QuickReactions
                    inMenu
                    current={myReaction}
                    onPick={react}
                    onExpand={() => {
                      setMenuOpen(false)
                      setAllEmoji(bubble.current?.getBoundingClientRect())
                    }}
                  />
                ) : undefined
              }
              open={menuOpen}
              onOpenChange={(open) => {
                // Opened from ⋯ itself: the list hangs from it.
                if (open) setMenuAt(null)
                setMenuOpen(open)
              }}
              at={menuAt}
            />
          )}
        </span>
      </div>
      {notice === null && (
        <ReactionChips
          className={styles.reactions}
          items={countReactions(shown.reactions)}
          onToggle={canReact ? (emoji) => react(emoji === myReaction ? null : emoji) : undefined}
          who={group && (() => Promise.resolve(reactors.map(({ actor, emoji }) => ({ name: actor ? actorName(actor) : '?', emoji }))))}
          onWho={group && (() => setShowingWho(true))}
        />
      )}
      {reactError !== null && (
        <p className={styles.sendError} role="alert">
          {t('messages.bubble.reactFailed')} {messagingErrorText(reactError, { remote })}
        </p>
      )}
      {allEmoji && (
        <Sheet title={t('reactions.title')} anchor={allEmoji} close={() => setAllEmoji(undefined)}>
          <EmojiGrid onPick={react} autoFocusSearch />
        </Sheet>
      )}
      {copied === 'done' && (
        <p className={styles.sending} role="status">
          {t('messages.bubble.copied')}
        </p>
      )}
      {copied === 'failed' && (
        <p className={styles.sendError} role="alert">
          {t('messages.bubble.copyFailed')}
        </p>
      )}
      {error !== null && (
        <p className={styles.sendError} role="alert">
          {messagingErrorText(error, { remote })}
        </p>
      )}
      <ConfirmDialog
        open={confirming}
        title={t('messages.bubble.deleteTitle')}
        confirmLabel={t('messages.bubble.delete')}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false)
          setError(null)
          thread.remove(row.id).catch(setError)
        }}
      >
        <p>{group ? t('groupChats.thread.deleteMessageBody') : t('messages.bubble.deleteBody', { name: otherName })}</p>
      </ConfirmDialog>
      {group && <WhoReactedDialog open={showingWho} reactors={reactors} onClose={() => setShowingWho(false)} />}
    </li>
  )
}

/** Who wrote a message, for those who see neither its side nor its colour. */
function Sender({ mine, name }: { mine: boolean; name: string }) {
  const { t } = useTranslation()
  return <span className={`visually-hidden ${styles.sender}`}>{mine ? t('messages.bubble.mine') : t('messages.bubble.from', { name })} </span>
}

/** As with Send: the field keeps focus, and a phone its keyboard open. */
const keepKeyboard = (e: ReactMouseEvent) => e.preventDefault()

/*
 * What keeps its own right click (the browser's menu): links, pictures, and
 * dialogs opened from the bubble, whose events bubble through it.
 */
const OWN_MENU = 'a, img, dialog'
/* What keeps its own tap: those, buttons, the menu itself, and the files. */
const OWN_TAP = 'a, img, dialog, button, [role="menu"], [data-files]'

/** Whether some of `element`'s text is selected: then a tap or right click is for that text. */
function selectedWithin(element: HTMLElement): boolean {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.toString().trim() === '') return false
  // A selection may start in another message and reach into this one.
  for (let i = 0; i < selection.rangeCount; i++) if (selection.getRangeAt(i).intersectsNode(element)) return true
  return false
}

/** Whether a message is one round video and nothing else: it stands with no bubble around it. */
const isRoundAlone = (text: string, files: { type: string }[]) => text === '' && files.length === 1 && isRound(files[0].type)

/** A file of the person's own, still on its way: `outgoing` says how far it got. */
function OutgoingFile({ file, outgoing }: { file: File; outgoing: Outgoing }) {
  const { i18n } = useTranslation()
  const part = outgoing.state === 'failed' ? null : outgoing.progress
  const tile: ReactNode = (
    <div className={styles.fileTile}>
      <Icon name={isVideo(file) ? 'video' : 'image'} size={18} />
      <span className={styles.fileName}>{file.name}</span>
      <span className={styles.fileSize}>{formatSize(file.size, i18n.resolvedLanguage ?? 'en')}</span>
    </div>
  )
  if (isRound(file.type)) return <RoundPreview file={file} part={part} />
  return isVideo(file) ? <VideoPreview file={file} part={part} otherwise={tile} /> : tile
}

/** The files a message of `name` names: pictures by their previews, videos to play, the others as tiles. */
function Attachments({ chatPath, row, refs, remote, name }: { chatPath: string; row: ChatRow; refs: FileRef[]; remote: boolean; name: string }) {
  const previews = new Map(refs.flatMap((ref) => (previewOf(ref) ? [[previewOf(ref), ref] as const] : [])))
  const stored = (ref: FileRef) => row.attachments.find((attachment) => attachment.ref === ref.id)
  return (
    <ul className={styles.files} data-files="">
      {refs
        .filter((ref) => previewOf(ref) === null)
        .map((ref) => {
          const file = stored(ref)
          const preview = previews.get(ref.id)
          const previewFile = preview && stored(preview)
          const video = videoInfo(ref)
          const shown = file && video && { chatPath, file, fileRef: ref, poster: previewFile, posterRef: preview, info: video, remote }
          return (
            <li key={ref.id}>
              {shown ? (
                video.round ? (
                  <RoundVideo {...shown} messageId={row.id} mine={row.mine} name={name} />
                ) : (
                  <VideoMessage {...shown} />
                )
              ) : file && preview && previewFile && isInlineImage(ref) ? (
                <Picture chatPath={chatPath} file={file} fileRef={ref} preview={previewFile} previewRef={preview} remote={remote} />
              ) : (
                <FileTile chatPath={chatPath} file={file} fileRef={ref} remote={remote} />
              )}
            </li>
          )
        })}
    </ul>
  )
}

function FileTile({ chatPath, file, fileRef, remote }: { chatPath: string; file?: MessageAttachment; fileRef: FileRef; remote: boolean }) {
  const { t, i18n } = useTranslation()
  const [state, setState] = useState<'idle' | 'loading' | { error: unknown }>('idle')
  return (
    <div className={styles.fileTile}>
      <Icon name="download" size={18} />
      <span className={styles.fileName}>{fileRef.name}</span>
      <span className={styles.fileSize}>{formatSize(fileRef.size, i18n.resolvedLanguage ?? 'en')}</span>
      {file ? (
        <button
          type="button"
          className={styles.linkButton}
          disabled={state === 'loading'}
          onClick={() => {
            setState('loading')
            attachmentBlob(chatPath, file, fileRef)
              .then((blob) => {
                saveFile(blob, fileRef.name)
                setState('idle')
              })
              .catch((error: unknown) => setState({ error }))
          }}
        >
          {state === 'loading' ? t('messages.file.downloading') : typeof state === 'object' ? t('app.retry') : t('messages.file.download')}
        </button>
      ) : (
        <span className={styles.fileSize}>{t('messages.file.missing')}</span>
      )}
      {typeof state === 'object' && (
        <span className={styles.fileError} role="alert">
          {messagingErrorText(state.error, { remote })}
        </span>
      )}
    </div>
  )
}

function Picture({
  chatPath,
  file,
  fileRef,
  preview,
  previewRef,
  remote,
}: {
  chatPath: string
  file: MessageAttachment
  fileRef: FileRef
  preview: MessageAttachment
  previewRef: FileRef
  remote: boolean
}) {
  const { t } = useTranslation()
  const [small, setSmall] = useState<Blob | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const [open, setOpen] = useState(false)
  const url = useObjectUrl(small)

  useEffect(() => {
    let live = true
    attachmentBlob(chatPath, preview, previewRef).then(
      (blob) => live && setSmall(blob),
      (cause: unknown) => live && setError(cause),
    )
    return () => {
      live = false
    }
  }, [chatPath, preview, previewRef, attempt])

  if (error !== null && !url)
    return (
      <div className={styles.fileTile}>
        <span className={styles.fileName}>{fileRef.name}</span>
        <span className={styles.fileError} role="alert">
          {messagingErrorText(error, { remote })}
        </span>
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => {
            setError(null)
            setAttempt((n) => n + 1)
          }}
        >
          {t('app.retry')}
        </button>
      </div>
    )

  return (
    <>
      <button type="button" className={styles.picture} onClick={() => setOpen(true)} aria-label={t('messages.file.open', { name: fileRef.name })}>
        {url ? <img src={url} alt={fileRef.name} /> : <span className={styles.picturePlaceholder}>{t('app.loading')}</span>}
      </button>
      {open && <PictureDialog chatPath={chatPath} file={file} fileRef={fileRef} remote={remote} onClose={() => setOpen(false)} />}
    </>
  )
}

/** The whole picture, downloaded and decrypted when asked for. */
function PictureDialog({
  chatPath,
  file,
  fileRef,
  remote,
  onClose,
}: {
  chatPath: string
  file: MessageAttachment
  fileRef: FileRef
  remote: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [blob, setBlob] = useState<Blob | null>(null)
  const [error, setError] = useState<unknown>(null)
  const url = useObjectUrl(blob)

  useEffect(() => {
    ref.current?.showModal()
    let live = true
    attachmentBlob(chatPath, file, fileRef).then(
      (whole) => live && setBlob(whole),
      (cause: unknown) => live && setError(cause),
    )
    return () => {
      live = false
    }
  }, [chatPath, file, fileRef])

  return (
    <dialog
      ref={ref}
      className={styles.pictureDialog}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className={styles.pictureBox}>
        <div className={styles.pictureHead}>
          <h2 id={titleId} className={styles.fileName}>
            {fileRef.name}
          </h2>
          {blob && (
            <button type="button" className={styles.linkButton} onClick={() => saveFile(blob, fileRef.name)}>
              {t('messages.file.save')}
            </button>
          )}
          <button type="button" className={styles.iconButton} aria-label={t('messages.file.close')} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        {url ? (
          <img src={url} alt={fileRef.name} className={styles.pictureWhole} />
        ) : error !== null ? (
          <p role="alert">{messagingErrorText(error, { remote })}</p>
        ) : (
          <p role="status">{t('messages.file.downloading')}</p>
        )}
      </div>
    </dialog>
  )
}
