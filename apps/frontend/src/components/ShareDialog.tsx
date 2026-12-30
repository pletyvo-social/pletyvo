import { ApiError, errorText } from '@pletyvo/api-client/api'
import { POST_LIMITS, POST_VISIBILITIES, sharePost } from '@pletyvo/core/posts'
import type { Post, PostVisibility } from '@pletyvo/types'
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import { Icon } from './Icon'
import { TextAreaField } from './TextAreaField'
import styles from './ShareDialog.module.css'

type Props = {
  open: boolean
  /** The post picked; for a share, the server shares what it shares. */
  post: Post
  /** The post that goes under the user's words, as it will show there. */
  preview: ReactNode
  onClose: () => void
  /** The share is on the user's wall: the new post. */
  onShared: (share: Post) => void
}

/**
 * Shares a post on the user's own wall: their words or none, the post under
 * them, and who reads it. A dialog on wide screens, a sheet from the bottom
 * on phones, as adding a friend is.
 */
export function ShareDialog({ open, post, preview, onClose, onShared }: Props) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const visId = useId()
  const explainId = useId()
  const [text, setText] = useState('')
  const [visibility, setVisibility] = useState<PostVisibility>('public')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      // showModal() would focus the Close button, but the user's words come first.
      dialog.querySelector('textarea')?.focus()
    }
    if (!open && dialog.open) dialog.close()
  }, [open])

  /** Starts afresh next time. */
  function reset() {
    setText('')
    setVisibility('public')
    setError('')
  }

  function close() {
    // Closing wouldn't stop a share on its way: the answer decides.
    if (busy) return
    reset()
    onClose()
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const share = await sharePost(post.id, { content: text.trim() || null, visibility })
      reset()
      onShared(share)
    } catch (failure) {
      // The server's words name one reason only; the post may also share one that is gone.
      setError(
        failure instanceof ApiError && failure.code === 'NOT_SHAREABLE' ? t('share.notShareable') : errorText(failure),
      )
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
        // Escape in a dialog inside this one (the preview's photo viewer) is that dialog's.
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        // A click on the backdrop lands on the <dialog> itself.
        if (e.target === e.currentTarget) close()
      }}
    >
      {open && (
        <form className={styles.box} onSubmit={(e) => void submit(e)} aria-busy={busy || undefined}>
          <div className={styles.head}>
            <h2 id={titleId} className={styles.title}>
              {t('share.title')}
            </h2>
            <button
              type="button"
              className={styles.iconButton}
              aria-label={t('share.close')}
              disabled={busy}
              onClick={close}
            >
              <Icon name="close" size={20} />
            </button>
          </div>

          <TextAreaField
            label={t('share.textLabel')}
            placeholder={t('share.textPlaceholder')}
            value={text}
            maxLength={POST_LIMITS.text}
            rows={3}
            // Read-only rather than disabled while it goes, so focus stays and the words stay readable.
            readOnly={busy}
            onChange={(e) => setText(e.target.value)}
          />

          {preview}

          <div className={styles.vis}>
            <label htmlFor={visId} className={styles.visLabel}>
              {t('visibility.label')}
            </label>
            <select
              id={visId}
              className={styles.select}
              value={visibility}
              disabled={busy}
              aria-describedby={visibility !== 'public' ? explainId : undefined}
              onChange={(e) => setVisibility(e.target.value as PostVisibility)}
            >
              {/* A share always goes on the user's own wall: the composer's words for it. */}
              {POST_VISIBILITIES.map((v) => (
                <option key={v} value={v}>
                  {t(`visibility.ownWall.${v}`)}
                </option>
              ))}
            </select>
          </div>
          {visibility !== 'public' && (
            <p id={explainId} className={styles.hint}>
              {t(`visibility.explain.ownWall.${visibility}`)}
            </p>
          )}

          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}

          <div className={styles.buttons}>
            <Button variant="secondary" disabled={busy} onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {t('share.submit')}
            </Button>
          </div>
        </form>
      )}
    </dialog>
  )
}
