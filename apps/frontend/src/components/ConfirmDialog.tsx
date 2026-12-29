import { type ReactNode, useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import styles from './ConfirmDialog.module.css'

type Props = {
  open: boolean
  title: string
  children?: ReactNode
  confirmLabel: string
  /** "Cancel" by default. */
  cancelLabel?: string
  /** `danger` (the default) for what can't be undone; `default` for a plain go-ahead. */
  tone?: 'danger' | 'default'
  onConfirm: () => void
  onCancel: () => void
}

/**
 * A modal question with Cancel and a confirm button. Built on <dialog>, so
 * focus stays inside, Escape cancels and focus returns to the opener.
 * Cancel gets the focus first: a stray Enter doesn't delete anything.
 */
export function ConfirmDialog({ open, title, children, confirmLabel, cancelLabel, tone = 'danger', onConfirm, onCancel }: Props) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const bodyId = useId()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      // Not autoFocus: that acts once, when mounted; this dialog may be mounted closed and opened many times.
      cancel.current?.focus()
    }
    if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={children ? bodyId : undefined}
      onCancel={(e) => {
        e.preventDefault()
        onCancel()
      }}
      // A phone's second "back" in a row closes it whatever the above says.
      onClose={(e) => e.target === e.currentTarget && open && onCancel()}
      onClick={(e) => {
        // A click on the backdrop lands on the <dialog> itself.
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div className={styles.box}>
        <h2 id={titleId} className={styles.title}>
          {title}
        </h2>
        {children && (
          <div id={bodyId} className={styles.body}>
            {children}
          </div>
        )}
        <div className={styles.buttons}>
          <Button ref={cancel} variant="secondary" onClick={onCancel}>
            {cancelLabel ?? t('common.cancel')}
          </Button>
          <Button className={tone === 'danger' ? styles.danger : undefined} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>
  )
}
