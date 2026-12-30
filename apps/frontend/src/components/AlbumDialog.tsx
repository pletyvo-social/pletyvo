import { errorText } from '@pletyvo/api-client/api'
import { ALBUM_LIMITS, createAlbum, deleteAlbum, updateAlbum } from '@pletyvo/core/albums'
import type { AlbumView } from '@pletyvo/types'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import { ConfirmDialog } from './ConfirmDialog'
import { TextAreaField } from './TextAreaField'
import { TextField } from './TextField'
import styles from './AlbumDialog.module.css'

type Props = {
  open: boolean
  /** The album to change; without one, the dialog makes a new album. */
  album?: AlbumView
  onClose: () => void
  /** The album as the server has it now. */
  onSaved: (album: AlbumView) => void
  /** After «Delete album» is confirmed and done. */
  onDeleted?: () => void
}

const length = (text: string) => [...text.trim()].length

/**
 * A new album's name and description, or an album's own to change (with
 * «Delete album» under them). Built on <dialog>, like ConfirmDialog.
 */
export function AlbumDialog({ open, album, onClose, onSaved, onDeleted }: Props) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      // Each opening starts from the album as it is, or empty.
      setTitle(album?.title ?? '')
      setDescription(album?.description ?? '')
      setError('')
      setBusy(false)
      dialog.showModal()
    }
    if (!open && dialog.open) dialog.close()
    // Only on opening: the album changing meanwhile doesn't reset what's typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const titleLength = length(title)
  const descriptionLength = length(description)
  const valid =
    titleLength > 0 && titleLength <= ALBUM_LIMITS.title && descriptionLength <= ALBUM_LIMITS.description

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!valid || busy) return
    setBusy(true)
    setError('')
    try {
      onSaved(album ? await updateAlbum(album.id, { title, description }) : await createAlbum({ title, description }))
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!album) return
    setConfirming(false)
    setBusy(true)
    setError('')
    try {
      await deleteAlbum(album.id)
      onDeleted?.()
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onCancel={(e) => {
        // Escape in the delete confirmation inside reaches here too: it closes only that.
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        if (!busy) onClose()
      }}
    >
      <form className={styles.box} onSubmit={(e) => void submit(e)} aria-busy={busy || undefined}>
        <h2 id={titleId} className={styles.title}>
          {album ? t('albums.dialog.editTitle') : t('albums.dialog.newTitle')}
        </h2>
        <TextField
          label={t('albums.dialog.name')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={ALBUM_LIMITS.title}
          required
          autoFocus
          aside={<Counter value={titleLength} max={ALBUM_LIMITS.title} />}
        />
        <TextAreaField
          label={t('albums.dialog.description')}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={ALBUM_LIMITS.description}
          rows={3}
          aside={<Counter value={descriptionLength} max={ALBUM_LIMITS.description} />}
        />
        <p className={styles.note}>{t('albums.dialog.audience')}</p>
        <p className={styles.error} role="alert">
          {error}
        </p>
        <div className={styles.buttons}>
          {album && (
            <Button variant="secondary" className={styles.delete} disabled={busy} onClick={() => setConfirming(true)}>
              {t('albums.dialog.delete')}
            </Button>
          )}
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" disabled={!valid || busy}>
            {album ? t('albums.dialog.save') : t('albums.dialog.create')}
          </Button>
        </div>
      </form>
      {album && (
        <ConfirmDialog
          open={confirming}
          title={t('albums.dialog.deleteTitle', { title: album.title })}
          confirmLabel={t('albums.dialog.deleteConfirm')}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        >
          <p>{t('albums.dialog.deleteBody', { count: album.photoCount })}</p>
        </ConfirmDialog>
      )}
    </dialog>
  )
}

/** "7 / 100", in the label row. */
function Counter({ value, max }: { value: number; max: number }) {
  return (
    <span className={styles.counter} data-over={value > max || undefined}>
      {value} / {max}
    </span>
  )
}
