import { StickerPicker, SentSticker } from './Stickers'
import type { Sticker } from '../lib/stickers'
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { errorText } from '../lib/api'
import { insertAtCaret } from '../lib/insertAtCaret'
import { POST_LIMITS, POST_VISIBILITIES, type PostPlace, type PostVisibility } from '../lib/posts'
import { Button } from './Button'
import { type DraftImage, useDraftImages } from '../lib/draftImages'
import { DraftImagePreviews } from './DraftImages'
import { Icon } from './Icon'
import styles from './Composer.module.css'

export type { DraftImage } from '../lib/draftImages'

/** What the composer hands over: the fields of the backend's `POST /walls/:wall/posts`. */
export type PostDraft = {
  text: string
  visibility: PostVisibility
  stickerId?: string
  images: DraftImage[]
}

type Props = {
  warnSticker?: boolean
  label: string
  placeholder: string
  /** Sends the post; on a rejection the draft stays, with the error under it. */
  onSubmit: (draft: PostDraft) => Promise<void>
  /** Where the post goes; decides the wording of the audience choices. */
  place: PostPlace
  /** Above the text, e.g. whom the post goes out as. */
  top?: ReactNode
  /** Extra controls next to the picture button. */
  tools?: ReactNode
  /** A line under the composer, e.g. who may delete the post. */
  hint?: ReactNode
  submitLabel?: string
  rows?: number
}

/** The counter shows once this much of the limit is used. */
const COUNTER_FROM = 0.9

export function Composer({ warnSticker, label, placeholder, onSubmit, place, top, tools, hint, submitLabel, rows = 2 }: Props) {
  const { t } = useTranslation()
  const id = useId()
  const visId = useId()
  const hintId = useId()
  const [sticker, setSticker] = useState<Sticker>()
  const [text, setText] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  const [visibility, setVisibility] = useState<PostVisibility>('public')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pictures = useDraftImages({ kind: 'post', limit: POST_LIMITS.media, onProblem: setError, locked: busy || !!sticker })
  const { images } = pictures

  const length = [...text.trim()].length
  const tooLong = length > POST_LIMITS.text
  // Words, pictures and videos (all uploaded), or both.
  const canSubmit = (length > 0 || images.length > 0 || !!sticker) && !tooLong && !pictures.reading && !pictures.unsent

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!canSubmit || busy) return
    setBusy(true)
    setError('')
    try {
      await onSubmit({ ...(sticker && { stickerId: sticker.id }), text: text.trim(), visibility, images: pictures.ready() })
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
      return
    }
    setSticker(undefined)
    pictures.clear()
    setText('')
    setVisibility('public')
    setBusy(false)
  }

  return (
    <form
      className={styles.form}
      onSubmit={(e) => void submit(e)}
      aria-busy={busy || undefined}
      // Pictures and a chosen audience live only here: a hidden tab keeps them (lib/appUpdate.ts).
      data-unsent={!!sticker || images.length > 0 || pictures.reading || visibility !== 'public' || undefined}
    >
      {top}
      <label htmlFor={id} className="visually-hidden">
        {label}
      </label>
      <textarea
        ref={field}
        id={id}
        rows={rows}
        className={styles.input}
        placeholder={placeholder}
        value={text}
        aria-invalid={tooLong || undefined}
        aria-describedby={hint || visibility !== 'public' ? hintId : undefined}
        onChange={(e) => setText(e.target.value)}
        onPaste={sticker ? undefined : pictures.paste}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit(e)
        }}
      />

      {sticker && warnSticker && <small>{t('stickers.warning')}</small>}
      {sticker && (
        <div>
          <SentSticker item={sticker} mine />
          <Button variant="secondary" size="sm" onClick={() => setSticker(undefined)}>
            {t('stickers.remove')}
          </Button>
        </div>
      )}
      <DraftImagePreviews draft={pictures} />

      <p className={styles.error} role="status">
        {error}
      </p>

      <div className={styles.bar}>
        {pictures.input}
        <Button variant="secondary" size="sm" className={styles.tool} disabled={pictures.full || !!sticker} onClick={pictures.open}>
          <Icon name="image" size={18} />
          {t('composer.addImage')}
        </Button>
        <StickerPicker
          warn={warnSticker}
          disabled={busy || pictures.reading}
          // A sticker goes alone, without photos.
          onPick={images.length ? undefined : setSticker}
          onEmoji={(emoji) => {
            const value = field.current && insertAtCaret(field.current, emoji)
            if (value != null) setText(value)
          }}
        />
        {tools}
        <span className={styles.vis}>
          <label htmlFor={visId} className={styles.visLabel}>
            {t('visibility.label')}
          </label>
          <select
            id={visId}
            className={styles.select}
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as PostVisibility)}
          >
            {POST_VISIBILITIES.map((v) => (
              <option key={v} value={v}>
                {t(`visibility.${place}.${v}`)}
              </option>
            ))}
          </select>
        </span>
        {length >= POST_LIMITS.text * COUNTER_FROM && (
          <span className={styles.counter} data-over={tooLong || undefined} aria-live="polite">
            {t('composer.left', { count: POST_LIMITS.text - length })}
          </span>
        )}
        <Button type="submit" size="sm" className={styles.submit} disabled={!canSubmit || busy}>
          {busy ? t('composer.publishing') : pictures.uploading ? t('composer.uploading') : (submitLabel ?? t('post.publish'))}
        </Button>
      </div>

      <div data-sticker-dock="" className="sticker-dock" />
      {(hint || visibility !== 'public') && (
        <p id={hintId} className={styles.hint}>
          {visibility !== 'public' && <>{t(`visibility.explain.${place}.${visibility}`)} </>}
          {hint}
        </p>
      )}
    </form>
  )
}
