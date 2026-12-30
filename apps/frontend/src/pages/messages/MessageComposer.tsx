import { sessionGeneration } from '@pletyvo/api-client/session'
import { typeOfFile } from '@pletyvo/api-client/uploads'
import { changeDraft, draftOf, inTurn, useDraft } from '@pletyvo/core/messages/drafts'
import { baseType, pickProblem, roundType } from '@pletyvo/core/messages/files'
import { formatSize } from '@pletyvo/core/messages/format'
import { isVideo, planVideo, readVideo, recordedSince } from '@pletyvo/core/messages/video'
import { StickerPicker } from '../../components/Stickers'
import { MAX_ATTACHMENTS } from '@pletyvo/e2ee'
import { useEffect, useId, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Icon } from '../../components/Icon'
import { enterSends } from '../../lib/enterSends'
import { isHeic, readHeic } from '../../lib/heic'
import { insertAtCaret } from '../../lib/insertAtCaret'
import { canRecordCircles } from '../../lib/messages/circleCamera'
import { CircleRecorder, type Hold } from './CircleRecorder'
import styles from './Messages.module.css'
import { VideoChip } from './VideoMessage'

/** Longest text a message takes here: well within what one ciphertext holds. */
export const MESSAGE_MAX = 8000

/** A press on the camera button this long records while it goes on; a shorter one opens the recorder. */
const HOLD_MS = 250

type Props = {
  /** Whose draft it is: what isn't sent stays for when the conversation is opened again. */
  conversationId: string
  onSend: (text: string, files: File[], sticker?: import('@pletyvo/core/stickers').StickerRef) => void
  /** Why nothing can be sent now; the field stays, disabled. */
  disabledReason?: string
  /** Files can't be sent yet (a request that waits): why. */
  noFilesReason?: string
}

/** The field under a conversation: text, files, send. */
export function MessageComposer({ conversationId, onSend, disabledReason, noFilesReason }: Props) {
  const { t, i18n } = useTranslation()
  const { text, files, preparing: waiting, problem } = useDraft(conversationId)
  const change = (to: Parameters<typeof changeDraft>[1]) => changeDraft(conversationId, to)
  const preparing = waiting > 0
  const input = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const fieldId = useId()
  const [recording, setRecording] = useState<{ hold?: Hold } | null>(null)
  const recordButton = useRef<HTMLButtonElement>(null)
  const holdTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(holdTimer.current), [])
  // When the browser's picker was opened: what is recorded in it is newer.
  const pickerOpened = useRef(Infinity)

  // A field that opens with a draft has its caret before it: an emoji picked first would go there.
  useEffect(() => {
    const end = field.current?.value.length ?? 0
    field.current?.setSelectionRange(end, end)
  }, [conversationId])

  const disabled = disabledReason !== undefined
  const takesFiles = noFilesReason === undefined
  const canRecord = takesFiles && !disabled && canRecordCircles()
  const canSend = !disabled && !preparing && (text.trim() !== '' || files.length > 0)

  const send = () => {
    if (!canSend) return
    onSend(text.trim(), files)
    change({ text: '', files: [], problem: null })
  }

  // The draft as it is once a HEIC photo is ready: files may be removed meanwhile.
  const now = () => draftOf(conversationId)

  const closeRecorder = () => {
    flushSync(() => setRecording(null))
    // After a finger's hold it needs no ring around it.
    recordButton.current?.focus(recording?.hold && { focusVisible: false })
  }

  /**
   * Attaches files. A HEIC photo goes as a JPEG, which every recipient can
   * open. A video is looked into first: it is made smaller as it is sent,
   * and one that never fits is refused here. `since`: when the picker opened.
   */
  const pick = (picked: File[], since = Infinity) => {
    // How large a HEIC photo or a video is shows once it is ready to send.
    if (!fits(picked.map((file) => (isHeic(file) || isVideo(file) ? { size: 0 } : file)))) return
    change({ problem: null })
    if (!preparing && !picked.some((file) => isHeic(file) || isVideo(file))) return add(picked)
    const session = sessionGeneration()
    change({ preparing: now().preparing + 1 })
    // What is picked while a HEIC photo is prepared goes in after it.
    inTurn(conversationId, async () => {
      const ready: File[] = []
      // What counts of each: a video that is made smaller is as large as it may be.
      const sizes: { size: number }[] = []
      const take = (file: File, sized: { size: number } = file) => {
        ready.push(file)
        sizes.push(sized)
      }
      let refused: typeof problem = null
      for (const file of picked) {
        // One that can't be read still goes, as the file it is.
        if (isHeic(file)) take((await readHeic(file)) ?? file)
        else if (isVideo(file)) {
          const facts = await readVideo(file)
          const round = facts !== null && recordedSince(facts, since)
          const plan = facts && planVideo(facts, round)
          if (plan?.how === 'refuse') refused = plan.problem
          else take(round ? new File([file], file.name, { type: roundType(baseType(typeOfFile(file))) }) : file, facts ? { size: 0 } : file)
        } else take(file)
      }
      // Signed out meanwhile: the draft went with that.
      if (sessionGeneration() !== session) return
      if (ready.length > 0 && fits(sizes)) add(ready)
      if (refused) change({ problem: refused })
      change({ preparing: now().preparing - 1 })
    })
  }

  const add = (more: File[]) => change({ files: [...now().files, ...more] })

  /** Whether `more` can go in too; if not, says why. */
  const fits = (more: { size: number }[]): boolean => {
    // Those in the draft were looked at as they went in.
    const found = pickProblem([...now().files.map(() => ({ size: 0 })), ...more])
    if (found) change({ problem: found })
    return !found
  }

  return (
    <form
      className={styles.composer}
      onSubmit={(e) => {
        e.preventDefault()
        send()
      }}
    >
      {disabledReason && <p className={styles.composerNote}>{disabledReason}</p>}
      {problem && (
        <p className={styles.sendError} role="alert">
          {problem === 'tooMany' ? t('messages.composer.tooMany', { count: MAX_ATTACHMENTS }) : t(`messages.errors.${problem}`)}
        </p>
      )}
      {preparing && (
        <p className={styles.composerNote} role="status">
          {t('messages.composer.preparing')}
        </p>
      )}
      {files.length > 0 && (
        <ul className={styles.picked} aria-label={t('messages.composer.picked')}>
          {files.map((file, i) => (
            <li key={`${file.name}-${i}`} className={styles.chip}>
              {isVideo(file) ? (
                <VideoChip file={file} />
              ) : (
                <>
                  <span className={styles.fileName}>{file.name}</span>
                  <span className={styles.fileSize}>{formatSize(file.size, i18n.resolvedLanguage ?? 'en')}</span>
                </>
              )}
              <button
                type="button"
                className={styles.iconButton}
                aria-label={t('messages.composer.remove', { name: file.name })}
                onClick={() => change({ files: files.filter((_, j) => j !== i) })}
              >
                <Icon name="close" size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className={styles.composerRow}>
        {takesFiles && (
          <>
            <button
              type="button"
              className={styles.attach}
              aria-label={t('messages.composer.attach')}
              disabled={disabled || preparing}
              onClick={() => {
                pickerOpened.current = Date.now()
                input.current?.click()
              }}
            >
              <Icon name="plus" />
            </button>
            <input
              ref={input}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                pick([...(e.target.files ?? [])], pickerOpened.current)
                e.target.value = ''
              }}
            />
          </>
        )}
        <label htmlFor={fieldId} className="visually-hidden">
          {t('messages.composer.label')}
        </label>
        <textarea
          ref={field}
          id={fieldId}
          className={styles.field}
          rows={1}
          value={text}
          maxLength={MESSAGE_MAX}
          disabled={disabled}
          placeholder={t('messages.composer.placeholder')}
          onChange={(e) => change({ text: e.target.value })}
          // A pasted picture (a screenshot, say) or video is attached, as in the post composer; text pastes as text.
          onPaste={(e) => {
            if (!takesFiles) return
            const pictures = [...e.clipboardData.files].filter((file) => file.type.startsWith('image/') || isVideo(file))
            if (pictures.length === 0) return
            e.preventDefault()
            pick(pictures)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && enterSends()) {
              e.preventDefault()
              send()
            }
          }}
        />
        <StickerPicker
          className={styles.stickers}
          disabled={disabled}
          onPick={(s) => onSend('', [], { id: s.id, caption: s.caption ?? '' })}
          onEmoji={(emoji) => {
            const value = field.current && insertAtCaret(field.current, emoji, MESSAGE_MAX)
            if (value != null) change({ text: value })
          }}
        />
        {canRecord && (
          <button
            ref={recordButton}
            type="button"
            className={styles.record}
            // A phone has no room for both: there it gives its place to Send once there is something to send.
            data-idle={text.trim() === '' && files.length === 0 && !preparing ? '' : undefined}
            aria-label={t('messages.round.record')}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              const hold = { pointer: e.pointerId, x: e.clientX }
              clearTimeout(holdTimer.current)
              // At once: the recorder listens for the finger from here on.
              holdTimer.current = setTimeout(() => flushSync(() => setRecording({ hold })), HOLD_MS)
            }}
            onPointerUp={() => clearTimeout(holdTimer.current)}
            onPointerCancel={() => clearTimeout(holdTimer.current)}
            onPointerLeave={() => clearTimeout(holdTimer.current)}
            // A long press is for recording, not for the browser's menu.
            onContextMenu={(e) => e.preventDefault()}
            // Also after a hold, on some browsers: the recorder is open then.
            onClick={() => setRecording((now) => now ?? {})}
          >
            <Icon name="roundVideo" />
          </button>
        )}
        <button
          type="submit"
          className={styles.send}
          disabled={!canSend}
          aria-label={t('messages.composer.send')}
          // The field keeps focus, and a phone its keyboard open, for the next message.
          onMouseDown={(e) => e.preventDefault()}
        >
          <span className={styles.sendText}>{t('messages.composer.send')}</span>
          <span className={styles.sendIcon}>
            <Icon name="send" size={20} />
          </span>
        </button>
      </div>
      <div data-sticker-dock="" className="sticker-dock" />
      {noFilesReason && <p className={styles.composerHint}>{noFilesReason}</p>}
      {recording && (
        <CircleRecorder
          hold={recording.hold}
          onSend={(file) => {
            closeRecorder()
            onSend('', [file])
          }}
          onClose={closeRecorder}
        />
      )}
    </form>
  )
}
