import { errorText } from '@pletyvo/api-client/api'
import { ALBUM_LIMITS } from '@pletyvo/core/albums'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import { TextAreaField } from './TextAreaField'
import styles from './AlbumDialog.module.css'

type Props = {
  /** The caption to change; null while closed. */
  caption: string | null
  open: boolean
  onClose: () => void
  /** Saves it; a rejection keeps the dialog open with the error. */
  onSave: (caption: string) => Promise<void>
}

/** A photo's caption in an album, to write or change. */
export function CaptionDialog({ caption, open, onClose, onSave }: Props) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      setText(caption ?? '')
      setError('')
      setBusy(false)
      dialog.showModal()
    }
    if (!open && dialog.open) dialog.close()
    // Only on opening: what's typed stays while it's open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const length = [...text.trim()].length
  const tooLong = length > ALBUM_LIMITS.caption

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (tooLong || busy) return
    setBusy(true)
    setError('')
    try {
      await onSave(text)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onClose()
      }}
    >
      <form className={styles.box} onSubmit={(e) => void submit(e)} aria-busy={busy || undefined}>
        <h2 id={titleId} className={styles.title}>
          {caption ? t('albums.caption.editTitle') : t('albums.caption.addTitle')}
        </h2>
        <TextAreaField
          label={t('albums.caption.label')}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={ALBUM_LIMITS.caption}
          rows={4}
          autoFocus
          hint={t('albums.caption.hint')}
          aside={
            <span className={styles.counter} data-over={tooLong || undefined}>
              {length} / {ALBUM_LIMITS.caption}
            </span>
          }
        />
        <p className={styles.error} role="alert">
          {error}
        </p>
        <div className={styles.buttons}>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" disabled={tooLong || busy}>
            {t('albums.caption.save')}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
