import { postForm, usePostForm } from '@pletyvo/core/drafts/postForm'
import { POST_VISIBILITIES, type PostDraft, type PostPlace } from '@pletyvo/core/posts'
import type { PostVisibility } from '@pletyvo/types'
import { StickerPicker, SentSticker } from './Stickers'
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { insertAtCaret } from '../lib/insertAtCaret'
import { Button } from './Button'
import { browserFiles, useDraftImages } from '../lib/draftImages'
import { DraftImagePreviews } from './DraftImages'
import { Icon } from './Icon'
import styles from './Composer.module.css'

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

export function Composer({ warnSticker, label, placeholder, onSubmit, place, top, tools, hint, submitLabel, rows = 2 }: Props) {
  const { t } = useTranslation()
  const id = useId()
  const visId = useId()
  const hintId = useId()
  const field = useRef<HTMLTextAreaElement>(null)
  const [form] = useState(() => postForm(browserFiles))
  const { text, write, sticker, setSticker, visibility, setVisibility, busy, ...post } = usePostForm(form)
  const pictures = useDraftImages(form.files, post.files)
  const tooLong = post.left < 0

  function submit(e: FormEvent) {
    e.preventDefault()
    void post.submit(onSubmit)
  }

  return (
    <form
      className={styles.form}
      onSubmit={submit}
      aria-busy={busy || undefined}
      // Pictures and a chosen audience live only here: a hidden tab keeps them (lib/appUpdate.ts).
      data-unsent={!!sticker || pictures.images.length > 0 || pictures.reading || visibility !== 'public' || undefined}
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
        onChange={(e) => write(e.target.value)}
        onPaste={sticker ? undefined : pictures.paste}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e)
        }}
      />

      {sticker && warnSticker && <small>{t('stickers.warning')}</small>}
      {sticker && (
        <div>
          <SentSticker item={sticker} mine />
          <Button variant="secondary" size="sm" onClick={() => setSticker(null)}>
            {t('stickers.remove')}
          </Button>
        </div>
      )}
      <DraftImagePreviews draft={pictures} />

      <p className={styles.error} role="status">
        {post.error}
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
          onPick={pictures.images.length ? undefined : setSticker}
          onEmoji={(emoji) => {
            const value = field.current && insertAtCaret(field.current, emoji)
            if (value != null) write(value)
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
        {post.counting && (
          <span className={styles.counter} data-over={tooLong || undefined} aria-live="polite">
            {t('composer.left', { count: post.left })}
          </span>
        )}
        <Button type="submit" size="sm" className={styles.submit} disabled={!post.canSubmit || busy}>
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
