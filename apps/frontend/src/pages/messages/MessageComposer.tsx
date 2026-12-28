import { StickerPicker } from '../../components/Stickers'
import { MAX_ATTACHMENTS } from '@pletyvo/e2ee'
import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Icon } from '../../components/Icon'
import { isHeic, readHeic } from '../../lib/heic'
import { insertAtCaret } from '../../lib/insertAtCaret'
import { changeDraft, draftOf, inTurn, useDraft } from '../../lib/messages/drafts'
import { pickProblem } from '../../lib/messages/files'
import { formatSize } from '../../lib/messages/format'
import { sessionGeneration } from '../../lib/session'
import styles from './Messages.module.css'

/** Longest text a message takes here: well within what one ciphertext holds. */
export const MESSAGE_MAX = 8000

/** Enter sends on a keyboard; on touch screens it's a new line, and the button sends. */
const enterSends = () => typeof matchMedia === 'undefined' || !matchMedia('(pointer: coarse)').matches

type Props = {
  /** Whose draft it is: what isn't sent stays for when the conversation is opened again. */
  conversationId: string
  onSend: (text: string, files: File[], sticker?: import('../../lib/stickers').StickerRef) => void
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

  // A field that opens with a draft has its caret before it: an emoji picked first would go there.
  useEffect(() => {
    const end = field.current?.value.length ?? 0
    field.current?.setSelectionRange(end, end)
  }, [conversationId])

  const disabled = disabledReason !== undefined
  const canSend = !disabled && !preparing && (text.trim() !== '' || files.length > 0)

  const send = () => {
    if (!canSend) return
    onSend(text.trim(), files)
    change({ text: '', files: [], problem: null })
  }

  // The draft as it is once a HEIC photo is ready: files may be removed meanwhile.
  const now = () => draftOf(conversationId)

  /** Attaches files. A HEIC photo goes as a JPEG, which every recipient can open. */
  const pick = (picked: File[]) => {
    // How large a HEIC photo is shows once it is a JPEG.
    if (!fits(picked.map((file) => (isHeic(file) ? { size: 0 } : file)))) return
    change({ problem: null })
    if (!preparing && !picked.some(isHeic)) return add(picked)
    const session = sessionGeneration()
    change({ preparing: now().preparing + 1 })
    // What is picked while a HEIC photo is prepared goes in after it.
    inTurn(conversationId, async () => {
      const ready: File[] = []
      // One that can't be read still goes, as the file it is.
      for (const file of picked) ready.push(isHeic(file) ? ((await readHeic(file)) ?? file) : file)
      // Signed out meanwhile: the draft went with that.
      if (sessionGeneration() !== session) return
      change({ preparing: now().preparing - 1 })
      if (fits(ready)) add(ready)
    })
  }

  const add = (more: File[]) => change({ files: [...now().files, ...more] })

  /** Whether `more` can go in too; if not, says why. */
  const fits = (more: { size: number }[]): boolean => {
    const found = pickProblem([...now().files, ...more])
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
          {problem === 'tooMany' ? t('messages.composer.tooMany', { count: MAX_ATTACHMENTS }) : t('messages.errors.tooLarge')}
        </p>
      )}
      {preparing && (
        <p className={styles.composerNote} role="status">
          {t('composer.preparing')}
        </p>
      )}
      {files.length > 0 && (
        <ul className={styles.picked} aria-label={t('messages.composer.picked')}>
          {files.map((file, i) => (
            <li key={`${file.name}-${i}`} className={styles.chip}>
              <span className={styles.fileName}>{file.name}</span>
              <span className={styles.fileSize}>{formatSize(file.size, i18n.resolvedLanguage ?? 'en')}</span>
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
        {noFilesReason === undefined && (
          <>
            <button
              type="button"
              className={styles.attach}
              aria-label={t('messages.composer.attach')}
              disabled={disabled || preparing}
              onClick={() => input.current?.click()}
            >
              <Icon name="plus" />
            </button>
            <input
              ref={input}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                pick([...(e.target.files ?? [])])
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
          // A pasted picture (a screenshot, say) is attached, as in the post composer; text pastes as text.
          onPaste={(e) => {
            if (noFilesReason !== undefined) return
            const pictures = [...e.clipboardData.files].filter((file) => file.type.startsWith('image/'))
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
    </form>
  )
}
